import "server-only";
import { isProfileId, type UserIdentity } from "@unitrack/contracts";
import { getDatabasePool } from "../db";
import type { PoolClient } from "pg";
import type { ReturnLoan } from "./types";
import { LoansError } from "../errors";
import type { ReturnEquipmentPort } from "./equipment-port";
import { getReturnDetails, hasActivePickup } from "./queries";
import { getReturnHistory } from "./history";

const statuses = {
  clear: "available",
  repair: "under_maintenance",
  missing: "inspection_required",
  lost: "lost",
} as const;

const conflict = (message: string) => new LoansError(409, "return_conflict", message);

export async function inspection(loanId: string, actor: UserIdentity, equipment: ReturnEquipmentPort) {
  const details = await getReturnDetails(loanId, actor.lab_id);
  if (!details) throw new LoansError(404, "loan_not_found", "Loan not found.");
  const loan = details.loan;
  if (!loan.returned_at) throw conflict("Finish recording the return before inspecting this item.");
  const [item, history] = await Promise.all([
    equipment.getItem(loan.item_id, actor.lab_id),
    getReturnHistory(loanId, loan.item_id, actor.lab_id, loan.returned_at, loan.due_date),
  ]);
  if (!item) throw new LoansError(404, "equipment_missing", "Equipment item not found.");
  return { loan, item, conditions: history.conditions };
}

async function hasInspectionPickup(loan: ReturnLoan, client: PoolClient) {
  const now = new Date();
  if (await hasActivePickup(loan, now, client)) return true;
  const result = await client.query<{ active: boolean }>(
    "select exists (select 1 from public.reservation_resources where resource_item_id = $1 and lab_id = $2 and status = 'confirmed' and start_at <= $3 and end_at > $3) as active",
    [loan.item_id, loan.lab_id, now],
  );
  return result.rows[0].active;
}

export async function resolveInspection(loanId: string, actor: UserIdentity, equipment: ReturnEquipmentPort, body: unknown) {
  const { outcome, note, recovered } = (body ?? {}) as Record<string, unknown>;
  if (typeof outcome !== "string" || !Object.hasOwn(statuses, outcome) || typeof note !== "string" ||
      !note.trim() || note.length > 1000 || !Array.isArray(recovered) ||
      recovered.length > 100 || !recovered.every(value => typeof value === "string" && isProfileId(value))) {
    throw new LoansError(400, "invalid_return", "Select an outcome and provide a note of up to 1,000 characters.");
  }
  const { loan, item, conditions } = await inspection(loanId, actor, equipment);
  if (item.status !== "inspection_required" || !conditions.length) throw conflict("This return is not eligible for inspection.");
  const missing = conditions.filter(row => row.conditionStatus === "missing");
  const missingIds = new Set(missing.flatMap(row => row.kitComponentId ? [row.kitComponentId] : []));
  if (outcome === "missing" && !missingIds.size) throw conflict("This return has no recorded missing kit component.");
  const recoveredIds = new Set<string>(recovered.map(value => value.toLowerCase()));
  if ([...recoveredIds].some(id => !missingIds.has(id)) || (outcome !== "clear" && recoveredIds.size > 0)) {
    throw new LoansError(400, "invalid_return", "Recovered components must match this return's missing kit components.");
  }
  if (outcome === "clear" && (missing.some(row => !row.kitComponentId) || recoveredIds.size !== missingIds.size)) {
    throw conflict("Account for every missing component before making this item available.");
  }
  const client = await getDatabasePool().connect();
  let broken = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["loans:item:" + item.id.toLowerCase()]);
    const evidence = await client.query<{ owner: string | null; active: boolean }>(
      "select case when return_operation->>'state' = 'completed' and return_operation #>> '{result,status}' = 'inspection_required' then (return_operation->>'key') || ':' || (return_operation->>'attempt') || ':apply' end as owner, exists (select 1 from public.loans active where active.item_id = l.item_id and active.lab_id = l.lab_id and active.returned_at is null) as active from public.loans l where l.id = $1 and l.lab_id = $2",
      [loanId, actor.lab_id],
    );
    const { owner, active } = evidence.rows[0] ?? {};
    if (!owner || active) throw conflict("The completed return could not be verified as eligible for inspection.");
    if (outcome === "clear" && await hasInspectionPickup(loan, client)) {
      throw conflict("An active pickup window prevents making this item available.");
    }
    const missingKey = "inspection:" + loanId + ":missing";
    const status = statuses[outcome as keyof typeof statuses];
    const change = {
      itemId: item.id,
      labId: actor.lab_id,
      changedBy: actor.sub,
      status,
      expectedStatus: ["inspection_required" as const],
      idempotencyKey: outcome === "missing" ? missingKey : "inspection:" + loanId + ":resolved",
      reason: "Inspection " + outcome + " for return " + loanId + ": " + note.trim() +
        (recoveredIds.size ? " | Recovered components: " + [...recoveredIds].sort().join(", ") : ""),
    };
    try {
      await equipment.changeStatus({ ...change, expectedOperationKey: owner });
    } catch (error) {
      if (outcome === "missing" || !(error instanceof LoansError) || error.code !== "equipment_rejected" || error.status !== 409) throw error;
      await equipment.changeStatus({ ...change, expectedOperationKey: missingKey });
    }
    await client.query("COMMIT");
    return { status };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { broken = true; }
    throw error;
  } finally {
    client.release(broken);
  }
}

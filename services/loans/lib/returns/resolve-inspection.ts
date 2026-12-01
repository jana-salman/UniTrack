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
  const recorded = await getDatabasePool().query<{ id: string; kit_component_id: string; notes: string | null; recorded_at: Date }>(
    "select id, kit_component_id, notes, recorded_at from public.condition_records where loan_id = $1 and item_id = $2 and lab_id = $3 and phase = 'inspection' and condition_status = 'missing' order by recorded_at, id",
    [loanId, item.id, actor.lab_id],
  );
  return { loan, item, conditions: history.conditions, inspectionConditions: recorded.rows.map(row => ({
    id: row.id, kitComponentId: row.kit_component_id, conditionStatus: "missing" as const, notes: row.notes, recordedAt: row.recorded_at.toISOString(),
  })) };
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
  const { outcome, note, recovered, missingComponentIds = [] } = (body ?? {}) as Record<string, unknown>;
  if (typeof outcome !== "string" || !Object.hasOwn(statuses, outcome) || typeof note !== "string" ||
      !note.trim() || note.length > 1000 || !Array.isArray(recovered) ||
      recovered.length > 100 || !recovered.every(value => typeof value === "string" && isProfileId(value)) ||
      !Array.isArray(missingComponentIds) || missingComponentIds.length > 100 ||
      !missingComponentIds.every(value => typeof value === "string" && isProfileId(value)) ||
      (outcome !== "missing" && missingComponentIds.length > 0)) {
    throw new LoansError(400, "invalid_return", "Select an outcome and provide a note of up to 1,000 characters.");
  }
  const { loan, item, conditions } = await inspection(loanId, actor, equipment);
  if (item.status !== "inspection_required" || !conditions.length) throw conflict("This return is not eligible for inspection.");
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
    const recorded = await client.query<{ kit_component_id: string }>(
      "select kit_component_id from public.condition_records where loan_id = $1 and item_id = $2 and lab_id = $3 and phase = 'inspection' and condition_status = 'missing'",
      [loanId, item.id, actor.lab_id],
    );
    const missing = [...conditions, ...recorded.rows.map(row => ({ conditionStatus: "missing", kitComponentId: row.kit_component_id }))].filter(row => row.conditionStatus === "missing");
    const missingIds = new Set(missing.flatMap(row => row.kitComponentId ? [row.kitComponentId] : []));
    if (outcome === "missing" && !missingIds.size && !missingComponentIds.length) throw conflict("This return has no recorded missing kit component.");
    const recoveredIds = new Set<string>(recovered.map(value => value.toLowerCase()));
    if ([...recoveredIds].some(id => !missingIds.has(id)) || (outcome !== "clear" && recoveredIds.size > 0)) {
      throw new LoansError(400, "invalid_return", "Recovered components must match this return's missing kit components.");
    }
    if (outcome === "clear" && (missing.some(row => !row.kitComponentId) || recoveredIds.size !== missingIds.size)) {
      throw conflict("Account for every missing component before making this item available.");
    }
    const selected = [...new Set<string>(missingComponentIds.map(value => value.toLowerCase()))].sort();
    if (selected.length) {
      const components = await equipment.getComponents(item.id, actor.lab_id);
      if (selected.some(id => !components.some(component => component.id === id))) {
        throw new LoansError(400, "invalid_return", "Select components belonging to this kit.");
      }
    }
    const missingKey = "inspection:" + loanId + ":missing";
    const discoveredKey = "inspection:" + loanId + ":discovered";
    const status = statuses[outcome as keyof typeof statuses];
    const change = {
      itemId: item.id,
      labId: actor.lab_id,
      changedBy: actor.sub,
      status,
      expectedStatus: ["inspection_required" as const],
      idempotencyKey: outcome === "missing" ? (selected.length ? discoveredKey : missingKey) : "inspection:" + loanId + ":resolved",
      reason: "Inspection " + outcome + " for return " + loanId + ": " + note.trim() +
        (selected.length ? " | Missing components: " + selected.join(", ") : "") +
        (recoveredIds.size ? " | Recovered components: " + [...recoveredIds].sort().join(", ") : ""),
    };
    try {
      await equipment.changeStatus({ ...change, expectedOperationKey: owner });
    } catch (error) {
      if (!(error instanceof LoansError) || error.code !== "equipment_rejected" || error.status !== 409) throw error;
      if (outcome === "missing" && !selected.length) throw error;
      // A discovery receipt without committed condition rows must be retried
      // with the same input before any resolution can consume that receipt.
      const previousOwner = outcome !== "missing" && recorded.rows.length ? discoveredKey : missingKey;
      await equipment.changeStatus({ ...change, expectedOperationKey: previousOwner });
    }
    // Insert after the Equipment transaction releases its row lock.
    for (const id of selected.filter(id => !missingIds.has(id))) {
      await client.query(
        "insert into public.condition_records (loan_id, item_id, lab_id, kit_component_id, phase, condition_status, notes, recorded_by) values ($1, $2, $3, $4, 'inspection', 'missing', $5, $6)",
        [loanId, item.id, actor.lab_id, id, note.trim(), actor.sub],
      );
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

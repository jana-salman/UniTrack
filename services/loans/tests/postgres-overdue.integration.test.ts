import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loanReturnLockKey, type UserIdentity } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import { PATCH } from "../../equipment/app/internal/overdue/route";
import { updateEquipmentStatus } from "../../equipment/lib/equipment-status-transaction";
import { reconcileOverdueLoans } from "../lib/loans/reconcile-overdue";
import type { EquipmentStatus, ReturnEquipmentPort } from "../lib/returns/equipment-port";
import { confirmReturn } from "../lib/returns/service";

vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => loans }));
vi.mock("../../equipment/lib/db", () => ({ getDatabasePool: () => equipment }));

const url = process.env.UNITRACK_TEST_DATABASE_URL;
const secret = "synthetic-overdue-test-secret";
const labId = 7001;
const borrower = "00000000-0000-4000-8000-000000000002";
const actor: UserIdentity = {
  kind: "user", role: "lab_assistant", sub: "00000000-0000-4000-8000-000000000001",
  lab_id: labId, rid: "overdue-test",
};
const due = "2002-01-01T03:00:00+03:00";
const borrowed = "2002-01-01T01:00:00+03:00";
const cleanReturn = { conditions: [{ kitComponentId: null, conditionStatus: "good" }] };
let admin: Pool;
let loans: Pool;
let equipment: Pool;
let dispatch: (request: Request) => Promise<Response>;

beforeEach(() => vi.stubEnv("INTERNAL_JWT_SECRET", secret));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(["student", "lab_assistant", "gateway"] as const)("rejects %s on the internal transition", async role => {
  const identity = role === "gateway"
    ? { kind: "service", role: "service", sub: role, lab_id: null, rid: "overdue-test" } as const
    : { ...actor, role };
  const token = await signInternalToken(identity, secret);
  const result = await PATCH(new Request("http://equipment.test/internal/overdue", {
    method: "PATCH", headers: { authorization: "Bearer " + token },
  }));
  expect(result.status).toBe(403);
});

describe.skipIf(!url).sequential("overdue workflow in disposable PostgreSQL", () => {
  beforeAll(() => {
    expect(url).toBe("postgresql://unitrack_local_test:local_test_only@127.0.0.1:" + Number(process.env.UNITRACK_LOCAL_TEST_PORT ?? "55433") + "/unitrack_test");
    admin = new Pool({ connectionString: url });
    loans = new Pool({ connectionString: url, options: "-c role=unitrack_loans_service" });
    equipment = new Pool({ connectionString: url, options: "-c role=unitrack_equipment_service" });
  });

  afterAll(async () => { await Promise.all([admin?.end(), loans?.end(), equipment?.end()]); });

  beforeEach(() => {
    vi.stubEnv("EQUIPMENT_SERVICE_URL", "http://equipment.test");
    dispatch = PATCH;
    vi.stubGlobal("fetch", (input: URL, init: RequestInit) => dispatch(new Request(input, init)));
  });

  async function fixture(options: { dueAt?: string; status?: EquipmentStatus; returned?: boolean; reservation?: "future" | "active" } = {}) {
    const itemId = randomUUID();
    const loanId = randomUUID();
    await admin.query(
      `insert into public.equipment_items (id, asset_code, name, category_id, lab_id, status, condition)
       values ($1, $2, 'Overdue fixture', 7101, $3, $4, 'good')`,
      [itemId, "LATE-" + itemId.slice(0, 12), labId, options.status ?? "checked_out"]);
    if (options.reservation) {
      const start = options.reservation === "future" ? "1 day" : "-1 hour";
      await admin.query(
        `insert into public.reservations (item_id, borrower_id, lab_id, start_at, end_at, status)
         values ($1, $2, $3, now() + $4::interval, now() + interval '2 days', 'confirmed')`,
        [itemId, borrower, labId, start]);
    }
    if (options.reservation === "future") return { itemId, loanId };
    // Seed historical custody directly in the disposable fixture. Runtime
    // operations below use the real restricted service roles.
    await admin.query(
      `insert into public.loans (id, item_id, borrower_id, lab_id, borrowed_at, due_date)
       values ($1, $2, $3, $4, $5, $6)`, [loanId, itemId, borrower, labId, borrowed, options.dueAt ?? due]);
    await admin.query(
      `insert into public.condition_records (loan_id, item_id, lab_id, phase, condition_status, recorded_by)
       values ($1, $2, $3, 'pickup', 'good', $4)`, [loanId, itemId, labId, actor.sub]);
    if (options.returned) await confirmReturn(loanId, cleanReturn, actor, port);
    return { itemId, loanId };
  }

  const port: ReturnEquipmentPort = {
    async getItem(itemId, requestedLab) {
      const { rows: [row] } = await equipment.query<{ status: EquipmentStatus }>(
        "select status from public.equipment_items where id = $1 and lab_id = $2", [itemId, requestedLab]);
      return row ? { id: itemId, labId: requestedLab, name: "", status: row.status } : null;
    },
    async changeStatus(input) {
      const client = await equipment.connect();
      try {
        return await updateEquipmentStatus(client, input.itemId, input.status, input.changedBy, input.labId, input.reason, {
          expectedStatus: input.expectedStatus, idempotencyKey: input.idempotencyKey,
          expectedOperationKey: input.expectedOperationKey, trackOperation: true,
        });
      } finally { client.release(); }
    },
    async getComponents() { return []; },
  };

  async function status(itemId: string) {
    return (await port.getItem(itemId, labId))?.status;
  }

  it("persists one audited transition and only advances checked-out, past-due active loans", async () => {
    const past = await fixture();
    const future = await fixture({ dueAt: "2099-01-01T00:00:00Z" });
    const reserved = await fixture({ status: "available", reservation: "future" });
    const completed = await fixture({ returned: true });
    const inspection = await fixture({ status: "inspection_required" });
    await Promise.all([reconcileOverdueLoans(), reconcileOverdueLoans()]);
    await reconcileOverdueLoans();
    expect(await status(past.itemId)).toBe("overdue");
    expect(await status(future.itemId)).toBe("checked_out");
    expect(await status(reserved.itemId)).toBe("available");
    expect(await status(completed.itemId)).toBe("available");
    expect(await status(inspection.itemId)).toBe("inspection_required");
    const history = await equipment.query(
      "select old_status, new_status, changed_by, changed_at from public.equipment_status_history where item_id = $1", [past.itemId]);
    expect(history.rows).toEqual([{ old_status: "checked_out", new_status: "overdue", changed_by: null, changed_at: expect.any(Date) }]);
  });

  it.each([
    { reconciled: true, reservation: undefined, condition: "good", result: "available" },
    { reconciled: false, reservation: "active", condition: "good", result: "reserved" },
    { reconciled: true, reservation: undefined, condition: "damaged", result: "inspection_required" },
  ] as const)("closes and records a late return to $result once", async ({ reconciled, reservation, condition, result }) => {
    const { itemId, loanId } = await fixture({ reservation });
    if (reconciled) await reconcileOverdueLoans();
    expect(await status(itemId)).toBe(reconciled ? "overdue" : "checked_out");
    const input = { conditions: [{ kitComponentId: null, conditionStatus: condition }] };
    const first = await confirmReturn(loanId, input, actor, port);
    expect(first).toMatchObject({ status: result, isLate: true });
    expect(await confirmReturn(loanId, input, actor, port)).toEqual(first);
    await reconcileOverdueLoans();
    expect(await status(itemId)).toBe(result);
    const loan = await loans.query("select borrowed_at, due_date, returned_at, borrower_id, return_operation from public.loans where id = $1", [loanId]);
    expect(loan.rows).toEqual([{
      borrowed_at: new Date(borrowed), due_date: new Date(due), returned_at: new Date(first.returnedAt),
      borrower_id: borrower, return_operation: expect.objectContaining({ state: "completed", result: first }),
    }]);
    const records = await loans.query("select phase, condition_status from public.condition_records where loan_id = $1 order by phase", [loanId]);
    expect(records.rows).toEqual([{ phase: "pickup", condition_status: "good" }, { phase: "return", condition_status: condition }]);
  });

  it("skips a loan locked for return and rejects an expired request after a later checkout", async () => {
    const { itemId, loanId } = await fixture();
    const lock = await loans.connect();
    try {
      await lock.query("select pg_advisory_lock(hashtextextended($1, 0))", [loanReturnLockKey(loanId)]);
      await reconcileOverdueLoans();
      expect(await status(itemId)).toBe("checked_out");
    } finally { lock.release(true); }

    let delayed: Request | undefined;
    dispatch = async request => {
      if ((await request.clone().json()).loanId !== loanId) return PATCH(request);
      delayed = request;
      throw new Error("Simulated timeout before delivery");
    };
    await expect(reconcileOverdueLoans()).rejects.toThrow("could not be reconciled");
    expect(delayed).toBeDefined();
    expect(await confirmReturn(loanId, cleanReturn, actor, port)).toMatchObject({ isLate: true, status: "available" });
    await equipment.query("update public.equipment_items set status = 'checked_out' where id = $1", [itemId]);
    const response = await PATCH(delayed!);
    expect(await response.json()).toEqual({ changed: false });
    expect(await status(itemId)).toBe("checked_out");
  });

  it("keeps the return lock until Equipment commits after a lost response", async () => {
    const { itemId, loanId } = await fixture();
    const itemLock = await admin.connect();
    let inFlight: Promise<Response> | undefined;
    try {
      await itemLock.query("begin");
      await itemLock.query("select id from public.equipment_items where id = $1 for update", [itemId]);
      dispatch = async request => {
        if ((await request.clone().json()).loanId !== loanId) return PATCH(request);
        inFlight = PATCH(request);
        await vi.waitFor(async () => {
          const { rows } = await admin.query(
            `select pid from pg_stat_activity where wait_event_type = 'Lock'
               and query like 'SELECT id, lab_id, status%FROM public.equipment_items%FOR UPDATE'`);
          expect(rows).toHaveLength(1);
        });
        throw new Error("Simulated lost HTTP response after Equipment verified the lease");
      };
      await expect(reconcileOverdueLoans()).rejects.toThrow("could not be reconciled");
      await expect(confirmReturn(loanId, cleanReturn, actor, port)).rejects.toMatchObject({ code: "return_conflict" });
    } finally {
      await itemLock.query("rollback");
      itemLock.release();
    }
    const response = await inFlight;
    expect(await response?.json()).toMatchObject({ status: "overdue", changed: true });
    expect(await confirmReturn(loanId, cleanReturn, actor, port)).toMatchObject({ isLate: true, status: "available" });
  });
});

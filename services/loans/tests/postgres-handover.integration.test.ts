// C430PRJCT-40 / S2-09 against DISPOSABLE PostgreSQL only (database/local-test/run.ps1).
// Loans runs as the restricted unitrack_loans_service group and Equipment as
// unitrack_equipment_service, after migrations 003-006 and the S2-09 migration.
// All rows below are synthetic and created by this file.
//
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isEligibleBorrower, type UserIdentity } from "@unitrack/contracts";
import { EquipmentStatusConflictError, IdempotencyKeyConflictError, updateEquipmentStatus } from "../../equipment/lib/equipment-status-transaction";
import type { EquipmentStatus, ReturnStatusChange } from "../lib/returns/equipment-port";
import type { HandoverEquipmentPort } from "../lib/handover/equipment-port";

vi.mock("server-only", () => ({}));
const database = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock("../lib/db", () => ({
  getDatabasePool: () => {
    if (!database.pool) throw new Error("Local integration pool is not ready");
    return database.pool;
  },
}));

import { checklistVersionOf, confirmHandover, recoverHandover } from "../lib/handover/service";
import { borrowerIneligible, borrowerUnavailable, borrowerUnverified, type BorrowerPort } from "../lib/users-http";
import { getHandoverDetails } from "../lib/handover/queries";
import { LoansError } from "../lib/errors";
import { createReservation } from "../lib/reservations/create";
import { inspection, resolveInspection } from "../lib/returns/resolve-inspection";
import { confirmReturn } from "../lib/returns/service";
import { cancelReservation } from "../lib/reservations/cancel";
vi.mock("../lib/equipment-http", () => ({ releaseReservedEquipment: vi.fn() }));

const expectedDatabaseUrl = "postgresql://unitrack_local_test:local_test_only@127.0.0.1:" + Number(process.env.UNITRACK_LOCAL_TEST_PORT ?? "55433") + "/unitrack_test";
const configuredDatabaseUrl = process.env.UNITRACK_TEST_DATABASE_URL;
const localDescribe = configuredDatabaseUrl ? describe.sequential : describe.skip;

const id = (suffix: string) => "00000000-0000-4000-8000-" + suffix.padStart(12, "0");
const labId = 7201;
const assistantId = id("901"), borrowerId = id("902"), inactiveBorrowerId = id("903"), otherAssistantId = id("904"), otherLabStudentId = id("905");
const otherLabId = 7202;
const items = { inspectionRace: id("970"), inspectionRollback: id("971"), inspectionRecovery: id("972"), commitFault: id("937"), fulfilRevoke: id("938"), noGrant: id("939"), itemLock: id("955"), cancelContract: id("956"), tc31: id("911"), tc34: id("912"), tc35: id("913"), tc37: id("914"), outage: id("915"), laterChange: id("916"), laterAba: id("918"), overlap: id("917"), finalCancel: id("931"), finalOverlap: id("932"), inactive: id("933"), interrupted: id("934"), componentChange: id("935"), availableRace: id("936"), nonStudent: id("951"), otherLab: id("952"), dateEdit: id("953"), noIdCheck: id("954") };
const reservations = { inspectionRace: id("980"), inspectionRollback: id("981"), inspectionRecovery: id("982"), commitFault: id("947"), fulfilRevoke: id("948"), noGrant: id("967"), itemLock: id("965"), cancelContract: id("966"), tc31: id("921"), tc34: id("922"), tc35: id("923"), tc37: id("924"), outage: id("925"), laterChange: id("926"), laterAba: id("929"), overlap: id("927"), finalCancel: id("941"), finalOverlap: id("942"), inactive: id("943"), interrupted: id("944"), componentChange: id("945"), availableRace: id("946"), nonStudent: id("961"), otherLab: id("962"), dateEdit: id("963"), noIdCheck: id("964") };
/** Reservation borrower per case (default: the active same-lab student). */
const borrowerFor: Partial<Record<keyof typeof reservations, string>> = { inactive: inactiveBorrowerId, nonStudent: otherAssistantId, otherLab: otherLabStudentId };
const overlapSecondReservation = id("928");
const names = ["Charger", "Cable", "Battery", "Case", "Tripod"];
const componentIds = (item: string) => names.map((_, index) => id(item.slice(-3) + "c" + index));
const actor: UserIdentity = { kind: "user", sub: assistantId, role: "lab_assistant", lab_id: labId, rid: "local-handover-test" };
const otherAssistant: UserIdentity = { ...actor, sub: otherAssistantId, rid: "local-handover-other" };

let admin: Pool, loansPool: Pool, equipmentPool: Pool, usersPool: Pool;
let usersDown = false;
let failNextCheckout = false;
// Hooks inject real database events between the Saga's steps.
const hooks: { beforeApply?: () => Promise<void>; afterApply?: () => Promise<void>; beforeUndo?: () => Promise<void> } = {};
function restricted(role: string): Pool {
  return new Pool({
    connectionString: configuredDatabaseUrl,
    max: 4,
    options: `-c role=${role}`,
  });
}

// Equipment port backed by Equipment's real SQL under its restricted role.
const equipment: HandoverEquipmentPort & { getComponents(): Promise<never[]> } = {
  async getItem(itemId, requestedLab) {
    const row = (await equipmentPool.query<{ id: string; lab_id: number; status: EquipmentStatus }>(
      "SELECT id, lab_id, status FROM public.equipment_items WHERE id = $1 AND lab_id = $2", [itemId, requestedLab])).rows[0];
    return row ? { id: row.id, name: "", labId: row.lab_id, status: row.status } : null;
  },
  async getKitComponents(itemId, requestedLab) {
    const rows = (await equipmentPool.query<{ id: string; component_name: string; is_active: boolean; is_required: boolean }>(
      "SELECT c.id, c.component_name, c.quantity_required, c.tracked_item_id, c.is_required, c.is_active FROM public.kit_components c JOIN public.kits k ON k.item_id = c.kit_item_id AND k.lab_id = c.lab_id WHERE c.kit_item_id = $1 AND c.lab_id = $2 ORDER BY c.component_name, c.id",
      [itemId, requestedLab])).rows;
    return rows.map(row => ({ id: row.id, name: row.component_name, isActive: row.is_active, isRequired: row.is_required }));
  },
  async changeStatus(input: ReturnStatusChange) {
    if (failNextCheckout) { failNextCheckout = false; throw new Error("Dummy Equipment outage before any change"); }
    const undo = input.idempotencyKey.endsWith(":undo");
    if (undo && hooks.beforeUndo) { const hook = hooks.beforeUndo; delete hooks.beforeUndo; await hook(); }
    if (!undo && hooks.beforeApply) { const hook = hooks.beforeApply; delete hooks.beforeApply; await hook(); }
    const client = await equipmentPool.connect();
    try {
      const result = await updateEquipmentStatus(client, input.itemId, input.status, input.changedBy, input.labId, input.reason, {
        expectedStatus: input.expectedStatus, expectedOperationKey: input.expectedOperationKey, idempotencyKey: input.idempotencyKey, trackOperation: true,
      });
      if (!undo && hooks.afterApply) { const hook = hooks.afterApply; delete hooks.afterApply; await hook(); }
      return { changed: result.changed };
    } catch (error) {
      // Same classification as the HTTP adapter: Equipment's 409 is a confirmed rejection.
      if (error instanceof EquipmentStatusConflictError || error instanceof IdempotencyKeyConflictError) throw new LoansError(409, "equipment_rejected", "Equipment rejected the return operation. Verify its status before retrying.");
      throw error;
    } finally { client.release(); }
  },
  async getComponents() { return []; },
};

// Users port backed by Users' real SQL under its restricted role (Loans itself
// never reads profiles). Users reports facts; the SAME shared rule as the HTTP
// adapter decides (PO via JS: active student of the reservation's lab, same id).
const users: BorrowerPort = {
  async verifyBorrower(borrower, reservationLab) {
    if (usersDown) throw borrowerUnavailable();
    const row = (await usersPool.query<{ id: string; full_name: string; role: string; lab_id: number; is_active: boolean }>(
      "SELECT id, full_name, role, lab_id, is_active FROM public.profiles WHERE id = $1", [borrower])).rows[0];
    if (!row) throw borrowerUnverified();
    if (!isEligibleBorrower(row, borrower, reservationLab)) throw borrowerIneligible();
    return { id: row.id, fullName: row.full_name, role: "student", labId: row.lab_id };
  },
};
const ports = { equipment, users };
/** Main-item row first (explicit condition), then one row per component. */
const kitChecklist = (item: string, change: (row: Record<string, unknown>, index: number) => Record<string, unknown> = row => row) =>
  [{ kitComponentId: null, checked: true, conditionStatus: "good", notes: "" },
    ...componentIds(item).map((kitComponentId, index) => change({ kitComponentId, checked: true, conditionStatus: "good", notes: "" }, index))];
/** Submit like the page: with the checklist version computed from Equipment's current data. */
async function submit(reservation: string, input: Record<string, unknown>, as: UserIdentity = actor) {
  const item = (await admin.query<{ item_id: string }>("select item_id from public.reservations where id = $1", [reservation])).rows[0].item_id;
  const checklistVersion = checklistVersionOf(item, await equipment.getKitComponents(item, labId));
  // The assistant's physical university-ID check is ticked unless a test overrides it.
  return confirmHandover(reservation, { checklistVersion, universityIdVerified: true, ...input }, as, ports);
}
/** The combined harness applies LJ's real S2-01 migration; this restores its exact column grant after deliberate revocation tests. */
const grantReservationStatus = () => admin.query("GRANT UPDATE (status) ON public.reservations TO unitrack_loans_service");
const revokeReservationStatus = () => admin.query("REVOKE UPDATE (status) ON public.reservations FROM unitrack_loans_service");
const reservationRow = async (reservation: string) => (await admin.query<{ status: string; state: string | null }>(
  "select status, handover_operation ->> 'state' as state from public.reservations where id = $1", [reservation])).rows[0];
async function cancelDuringHandover(reservation: string): Promise<"cancelled" | "blocked"> {
  try {
    const outcome = await cancelReservation(reservation, { ...actor, sub: borrowerId, role: "student" });
    return outcome.status;
  } catch (error) {
    if (error instanceof LoansError && error.code === "reservation_not_cancellable") return "blocked";
    throw error;
  }
}
/** A destroyed connection releases its session lock asynchronously; wait for it. */
async function advisoryLocksReleased() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if ((await admin.query<{ n: number }>("select count(*)::int as n from pg_locks where locktype = 'advisory'")).rows[0].n === 0) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Advisory locks were not released");
}
const itemStatus = async (item: string) => (await admin.query<{ status: string }>("select status from public.equipment_items where id = $1", [item])).rows[0].status;
const loansFor = async (reservation: string) => (await admin.query("select * from public.loans where reservation_id = $1", [reservation])).rows;
const pickupFor = async (loan: string) => (await admin.query("select * from public.condition_records where loan_id = $1 and phase = 'pickup' order by kit_component_id nulls first", [loan])).rows;

localDescribe("C430PRJCT-40 handover on disposable PostgreSQL", () => {
  beforeAll(async () => {
    if (configuredDatabaseUrl !== expectedDatabaseUrl) throw new Error("Refusing database integration test: use only database/local-test/run.ps1");
    admin = new Pool({ connectionString: configuredDatabaseUrl, max: 2 });
    loansPool = restricted("unitrack_loans_service");
    equipmentPool = restricted("unitrack_equipment_service");
    usersPool = restricted("unitrack_users_service");
    database.pool = loansPool;
    expect(await admin.query("SELECT has_column_privilege('unitrack_loans_service', 'public.reservations', 'status', 'UPDATE') AS allowed")).toMatchObject({ rows: [{ allowed: true }] });
    // Synthetic fixtures owned by this test file (fresh tmpfs container each run).
    await admin.query("insert into auth.users (id) values ($1), ($2), ($3), ($4), ($5) on conflict do nothing", [assistantId, borrowerId, inactiveBorrowerId, otherAssistantId, otherLabStudentId]);
    await admin.query("insert into public.labs (id, code, name) overriding system value values ($1, 'S2-09-TEST', 'Disposable Handover Lab'), ($2, 'S2-09-OTHER', 'Other Disposable Lab') on conflict do nothing", [labId, otherLabId]);
    await admin.query("insert into public.equipment_categories (id, name, description) overriding system value values (7201, 'S2-09 Kits', 'Synthetic') on conflict do nothing");
    await admin.query(`insert into public.profiles (id, full_name, university_email, role, lab_id) values
      ($1, 'Handover Assistant', 's209-assistant@lau.edu', 'lab_assistant', $3), ($2, 'Handover Student', 's209-student@lau.edu', 'student', $3),
      ($4, 'Inactive Student', 's209-inactive@lau.edu', 'student', $3), ($5, 'Second Assistant', 's209-assistant2@lau.edu', 'lab_assistant', $3) on conflict do nothing`, [assistantId, borrowerId, labId, inactiveBorrowerId, otherAssistantId]);
    await admin.query("update public.profiles set is_active = false where id = $1", [inactiveBorrowerId]);
    await admin.query("insert into public.profiles (id, full_name, university_email, role, lab_id) values ($1, 'Other Lab Student', 's209-otherlab@lau.edu', 'student', $2) on conflict do nothing", [otherLabStudentId, otherLabId]);
    for (const [key, item] of Object.entries(items)) {
      const kit = key !== "tc35";
      const startStatus = key === "tc35" || key === "availableRace" ? "available" : "reserved";
      await admin.query("insert into public.equipment_items (id, asset_code, name, category_id, lab_id, status, condition) values ($1, $2, $3, 7201, $4, $5, 'good')",
        [item, "S209-" + key.toUpperCase(), kit ? "Five-component kit " + key : "Oscilloscope", labId, startStatus]);
      if (kit) {
        await admin.query("insert into public.kits (item_id, lab_id) values ($1, $2)", [item, labId]);
        for (const [index, componentName] of names.entries()) {
          await admin.query("insert into public.kit_components (id, kit_item_id, lab_id, component_name) values ($1, $2, $3, $4)", [componentIds(item)[index], item, labId, componentName]);
        }
      }
      await admin.query("insert into public.reservations (id, item_id, borrower_id, lab_id, start_at, end_at, status) values ($1, $2, $3, $4, now() - interval '1 hour', now() + interval '7 days', 'confirmed')",
        [reservations[key as keyof typeof reservations], item, borrowerFor[key as keyof typeof reservations] ?? borrowerId, labId]);
    }
    // Same item, same window, but PENDING: LJ's S2-02 exclusion constraint
    // (reservations_no_overlapping_confirmed) correctly refuses a second
    // overlapping CONFIRMED row, so the overlap test below proves that refusal
    // instead of seeding an impossible state.
    await admin.query("insert into public.reservations (id, item_id, borrower_id, lab_id, start_at, end_at, status) values ($1, $2, $3, $4, now() - interval '1 hour', now() + interval '7 days', 'pending')",
      [overlapSecondReservation, items.overlap, borrowerId, labId]);
    // An inactive component must not be required or accepted.
    await admin.query("insert into public.kit_components (id, kit_item_id, lab_id, component_name, is_active) values ($1, $2, $3, 'Retired lens cap', false)", [id("911c9"), items.tc31, labId]);
  });

  afterAll(async () => {
    database.pool = null;
    await Promise.all([admin?.end(), loansPool?.end(), equipmentPool?.end(), usersPool?.end()]);
  });

  it("runs a student reservation through assistant handover, return and inspection", async () => {
    const itemId = id("973");
    await admin.query("insert into public.equipment_items (id, asset_code, name, category_id, lab_id, status, condition) values ($1, 'S3-LIFECYCLE', 'Synthetic equipment', 7201, $2, 'available', 'good')", [itemId, labId]);
    const now = Date.now();
    const reservation = await createReservation({
      itemId, startAt: new Date(now - 1000).toISOString(), endAt: new Date(now + 3600000).toISOString(),
    }, { ...actor, sub: borrowerId, role: "student" }, {
      async getReservationItem(id) {
        const item = await equipment.getItem(id, labId);
        return item && { id, lab_id: labId, status: item.status, is_restricted: false };
      },
      async getReservationComponents() { return []; },
    }, new Date(now - 2000));
    const { loanId } = await submit(reservation.id, {
      studentConfirmed: true, acknowledgedMissing: [],
      conditions: [{ kitComponentId: null, checked: true, conditionStatus: "good", notes: "" }],
    });
    expect(await itemStatus(itemId)).toBe("checked_out");
    await confirmReturn(loanId, { conditions: [{ kitComponentId: null, conditionStatus: "damaged", notes: "Check casing" }] }, actor, equipment);
    expect(await itemStatus(itemId)).toBe("inspection_required");
    await expect(resolveInspection(loanId, actor, equipment, { outcome: "repair", recovered: [], note: "Confirmed damage" })).resolves.toEqual({ status: "under_maintenance" });
    expect(await itemStatus(itemId)).toBe("under_maintenance");
    expect(await loansFor(reservation.id)).toEqual([expect.objectContaining({ id: loanId, returned_at: expect.any(Date) })]);
  });

  async function damagedReturn(key: "inspectionRace" | "inspectionRollback" | "inspectionRecovery") {
    const { loanId } = await submit(reservations[key], { studentConfirmed: true, acknowledgedMissing: [], conditions: kitChecklist(items[key]) });
    await confirmReturn(loanId, { conditions: kitChecklist(items[key]).map(row => ({
      kitComponentId: row.kitComponentId,
      conditionStatus: row.kitComponentId === null ? "damaged" : "good",
      notes: row.kitComponentId === null ? "Cracked case" : "",
    })) }, actor, equipment);
    expect(await itemStatus(items[key])).toBe("inspection_required");
    return loanId;
  }

  it("inspection race allows only one conflicting decision and one immutable audit", async () => {
    const loanId = await damagedReturn("inspectionRace");
    const results = await Promise.allSettled(["clear", "repair"].map(outcome =>
      resolveInspection(loanId, actor, equipment, { outcome, recovered: [], note: "Verified on bench" })));
    const winner = results.find(result => result.status === "fulfilled");
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    const audit = await admin.query("select new_status, changed_by, changed_at, reason from public.equipment_status_history where request_key = $1", ["inspection:" + loanId + ":resolved"]);
    expect(audit.rows).toEqual([{ new_status: winner?.value.status, changed_by: actor.sub, changed_at: expect.any(Date), reason: expect.stringContaining("Verified on bench") }]);
    expect(await itemStatus(items.inspectionRace)).toBe(winner?.value.status);
  });

  it("rolls back the equipment change if the audit insert is denied", async () => {
    const loanId = await damagedReturn("inspectionRollback");
    await admin.query("revoke insert on public.equipment_status_history from unitrack_equipment_service");
    try {
      await expect(resolveInspection(loanId, actor, equipment, { outcome: "repair", recovered: [], note: "Repair needed" }))
        .rejects.toMatchObject({ code: "42501" });
    } finally {
      await admin.query("grant insert on public.equipment_status_history to unitrack_equipment_service");
    }
    expect(await itemStatus(items.inspectionRollback)).toBe("inspection_required");
    expect((await admin.query("select 1 from public.equipment_status_history where request_key = $1", ["inspection:" + loanId + ":resolved"])).rowCount).toBe(0);
  });

  it("persists a newly missing component and audits its recovery without changing custody", async () => {
    const loanId = await damagedReturn("inspectionRecovery");
    const component = componentIds(items.inspectionRecovery)[0];
    const port = { ...equipment, getComponents: () => equipment.getKitComponents(items.inspectionRecovery, labId) };
    const before = await loansFor(reservations.inspectionRecovery);
    const pickup = await pickupFor(loanId);
    const report = { outcome: "missing", recovered: [], missingComponentIds: [component], note: "Charger missing" };
    await resolveInspection(loanId, actor, port, report);
    await resolveInspection(loanId, actor, port, report);
    const details = await inspection(loanId, actor, port);
    expect(details.inspectionConditions).toEqual([expect.objectContaining({ kitComponentId: component, conditionStatus: "missing", notes: "Charger missing" })]);
    expect(await itemStatus(items.inspectionRecovery)).toBe("inspection_required");
    await expect(resolveInspection(loanId, actor, port, { outcome: "clear", recovered: [], note: "Checked" })).rejects.toMatchObject({ status: 409 });
    await resolveInspection(loanId, actor, port, { outcome: "clear", recovered: [component], note: "Charger recovered" });
    expect(await itemStatus(items.inspectionRecovery)).toBe("available");
    expect(await loansFor(reservations.inspectionRecovery)).toEqual(before);
    expect(await pickupFor(loanId)).toEqual(pickup);
    const audit = await admin.query("select reason from public.equipment_status_history where request_key = $1", ["inspection:" + loanId + ":resolved"]);
    expect(audit.rows).toEqual([{ reason: expect.stringContaining(component) }]);
  });

  it("TC-3.1: main item + five Good components + ID check + confirmation -> one loan, six pickup records, Borrowed; replay writes nothing", async () => {
    const input = { studentConfirmed: true, conditions: kitChecklist(items.tc31) };
    const result = await submit(reservations.tc31, input);
    expect(result).toMatchObject({ reservationId: reservations.tc31, itemId: items.tc31, borrowerId, status: "checked_out" });
    expect(await itemStatus(items.tc31)).toBe("checked_out");
    const [loan] = await loansFor(reservations.tc31);
    expect(loan).toMatchObject({ id: result.loanId, borrower_id: borrowerId, item_id: items.tc31, lab_id: labId, returned_at: null, return_operation: null });
    expect(loan.student_confirmed_at).toBeInstanceOf(Date);
    // Minimal evidence of the assistant's physical university-ID check.
    expect(loan.university_id_verified_by).toBe(assistantId);
    expect(loan.university_id_verified_at.toISOString()).toBe(result.universityIdVerifiedAt);
    expect(loan.due_date.toISOString()).toBe(result.dueDate);
    const pickup = await pickupFor(result.loanId);
    expect(pickup).toHaveLength(6);
    expect(pickup.map(row => row.kit_component_id ?? "main").sort()).toEqual(["main", ...componentIds(items.tc31)].sort());
    expect(pickup.every(row => row.phase === "pickup" && row.condition_status === "good" && row.recorded_by === assistantId)).toBe(true);
    const history = await admin.query("select old_status, new_status, request_key from public.equipment_status_history where item_id = $1", [items.tc31]);
    expect(history.rows).toEqual([{ old_status: "reserved", new_status: "checked_out", request_key: expect.stringMatching(/^handover:.+:0:apply$/) }]);

    // PO decision: the same transaction marked the reservation fulfilled.
    expect(await reservationRow(reservations.tc31)).toEqual({ status: "fulfilled", state: "completed" });

    // Completed retry: same result although the reservation is now fulfilled.
    expect(await submit(reservations.tc31, input)).toEqual(result);
    expect(await recoverHandover(reservations.tc31, otherAssistant, ports)).toEqual(result);
    expect(await loansFor(reservations.tc31)).toHaveLength(1);
    expect(await pickupFor(result.loanId)).toHaveLength(6);
    expect((await getHandoverDetails(reservations.tc31, labId, assistantId))?.handover?.pickupConditions).toHaveLength(6);

    // Existing Return accepts this pickup shape (main row + every pickup component).
    const returned = await confirmReturn(result.loanId, { conditions: [{ kitComponentId: null, conditionStatus: "good" }, ...componentIds(items.tc31).map(kitComponentId => ({ kitComponentId, conditionStatus: "good" }))] }, actor, equipment);
    expect(returned).toMatchObject({ status: "available", isLate: false });
    // Return leaves the reservation fulfilled; a late retry still replays the result, writing nothing.
    expect(await reservationRow(reservations.tc31)).toEqual({ status: "fulfilled", state: "completed" });
    expect(await submit(reservations.tc31, input)).toEqual(result);
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items.tc31])).rows[0].n).toBe(2);
  });

  it("TC-3.4: a missing charger is stored as missing with its note", async () => {
    const result = await submit(reservations.tc34, { studentConfirmed: true, acknowledgedMissing: [componentIds(items.tc34)[0]], conditions: kitChecklist(items.tc34, (row, i) => i === 0 ? { ...row, conditionStatus: "missing", notes: "Charger not in the case" } : row) });
    const charger = (await pickupFor(result.loanId)).find(row => row.kit_component_id === componentIds(items.tc34)[0]);
    expect(charger).toMatchObject({ condition_status: "missing", notes: "Charger not in the case" });
    expect(await itemStatus(items.tc34)).toBe("checked_out");
  });

  it("TC-3.5: non-kit existing damage is saved with its note (no photo); Return treats it as pre-existing", async () => {
    const result = await submit(reservations.tc35, { studentConfirmed: true, conditions: [{ kitComponentId: null, checked: true, conditionStatus: "damaged", notes: "Dent on the side panel" }] });
    expect(await pickupFor(result.loanId)).toEqual([expect.objectContaining({ kit_component_id: null, condition_status: "damaged", notes: "Dent on the side panel" })]);
    const returned = await confirmReturn(result.loanId, { conditions: [{ kitComponentId: null, conditionStatus: "damaged" }] }, actor, equipment);
    expect(returned.status).toBe("available");
  });

  it("TC-3.7: without confirmation the item stays Reserved and no loan exists; then concurrent confirmations create exactly one", async () => {
    await expect(submit(reservations.tc37, { studentConfirmed: false, conditions: kitChecklist(items.tc37) })).rejects.toMatchObject({ code: "student_confirmation_required" });
    expect(await itemStatus(items.tc37)).toBe("reserved");
    expect(await loansFor(reservations.tc37)).toHaveLength(0);
    expect((await admin.query("select handover_operation from public.reservations where id = $1", [reservations.tc37])).rows[0].handover_operation).toBeNull();

    const input = { studentConfirmed: true, conditions: kitChecklist(items.tc37) };
    const results = await Promise.allSettled([1, 2, 3].map(() => submit(reservations.tc37, input)));
    expect(results.filter(r => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    expect(await loansFor(reservations.tc37)).toHaveLength(1);
    const keyed = await admin.query("select count(*)::int as count from public.equipment_status_history where item_id = $1 and new_status = 'checked_out'", [items.tc37]);
    expect(keyed.rows[0].count).toBe(1);
  });

  it("Equipment outage leaves a durable plan and no loan; the same retry completes", async () => {
    failNextCheckout = true;
    const input = { studentConfirmed: true, conditions: kitChecklist(items.outage) };
    await expect(submit(reservations.outage, input)).rejects.toMatchObject({ code: "handover_state_uncertain" });
    expect(await loansFor(reservations.outage)).toHaveLength(0);
    expect(await itemStatus(items.outage)).toBe("reserved");
    expect((await admin.query("select handover_operation ->> 'state' as state from public.reservations where id = $1", [reservations.outage])).rows[0].state).toBe("planned");
    await submit(reservations.outage, input);
    expect(await loansFor(reservations.outage)).toHaveLength(1);
  });

  // Real independent change through Equipment's own transaction while our local
  // save is failing (a manager moving the item to repair, possibly and back).
  async function independentChange(item: string, statuses: EquipmentStatus[]) {
    for (const [index, status] of statuses.entries()) {
      const client = await equipmentPool.connect();
      try { await updateEquipmentStatus(client, item, status, assistantId, labId, "Independent legitimate change", { expectedStatus: [index === 0 ? "checked_out" : statuses[index - 1]] }); }
      finally { client.release(); }
    }
  }
  it.each([
    ["a later change to Under Repair", "laterChange", ["under_maintenance"], "under_maintenance"],
    ["a later change that returns to checked_out (ABA)", "laterAba", ["under_maintenance", "checked_out"], "checked_out"],
  ] as const)("restoring Reserved cannot overwrite %s", async (_name, key, statuses, finalStatus) => {
    const item = items[key], reservation = reservations[key];
    // Make the local loan transaction fail AFTER checkout: another active loan
    // for the item violates loans_one_active_per_item (real unique index).
    hooks.afterApply = async () => { await admin.query("insert into public.loans (item_id, borrower_id, lab_id, due_date) values ($1, $2, $3, now() + interval '1 day')", [item, borrowerId, labId]); };
    hooks.beforeUndo = () => independentChange(item, [...statuses]);
    await expect(submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) })).rejects.toMatchObject({ code: "handover_state_uncertain" });
    expect(await itemStatus(item)).toBe(finalStatus);
    expect(await loansFor(reservation)).toHaveLength(0);
    const history = await admin.query<{ new_status: string; request_key: string | null }>("select new_status, request_key from public.equipment_status_history where item_id = $1 order by id", [item]);
    expect(history.rows.map(row => row.new_status)).toEqual(["checked_out", ...statuses]);
    expect(history.rows.some(row => row.request_key?.endsWith(":undo"))).toBe(false);
    expect((await admin.query("select handover_operation ->> 'state' as state from public.reservations where id = $1", [reservation])).rows[0].state).toBe("compensating");
    // A retry stays blocked for staff reconciliation and still changes nothing.
    await expect(submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) })).rejects.toMatchObject({ code: "handover_state_uncertain" });
    expect(await itemStatus(item)).toBe(finalStatus);
  });

  /** Resolves "accepted" or rejects with the PostgreSQL error, for constraint assertions. */
  const attempt = (sql: string, values: unknown[]) => admin.query(sql, values).then(() => "accepted" as const);
  const S2_02_REJECTION = { code: "23P01", constraint: "reservations_no_overlapping_confirmed" };

  it("S2-02 + SC rule on real PostgreSQL: a second eligible reservation cannot be created; a pending overlap never blocks or gets handed over", async () => {
    // The multiple-eligible state the SC rule BLOCKs can no longer be created:
    // neither a new overlapping confirmed row nor confirming the pending one.
    // (Loans still checks eligibleCount === 1 as defence in depth; that refusal
    // is covered with modeled data in handover-service.test.ts.)
    await expect(attempt("insert into public.reservations (item_id, borrower_id, lab_id, start_at, end_at, status) values ($1, $2, $3, now() - interval '30 minutes', now() + interval '1 day', 'confirmed')",
      [items.overlap, borrowerId, labId])).rejects.toMatchObject(S2_02_REJECTION);
    await expect(attempt("update public.reservations set status = 'confirmed' where id = $1", [overlapSecondReservation])).rejects.toMatchObject(S2_02_REJECTION);
    expect(await reservationRow(overlapSecondReservation)).toEqual({ status: "pending", state: null });

    // Concurrent attempts: the pending reservation is refused; the confirmed one
    // (submitted twice) yields exactly one loan and one checkout.
    const input = { studentConfirmed: true, conditions: kitChecklist(items.overlap) };
    const [pending, ...confirmed] = await Promise.allSettled([overlapSecondReservation, reservations.overlap, reservations.overlap].map(r => submit(r, input)));
    expect(pending).toMatchObject({ status: "rejected", reason: { status: 409, message: "Only confirmed reservations can be handed over." } });
    expect(confirmed.some(r => r.status === "fulfilled")).toBe(true);
    expect(await admin.query("select reservation_id from public.loans where item_id = $1", [items.overlap]).then(r => r.rows)).toEqual([{ reservation_id: reservations.overlap }]);
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1 and new_status = 'checked_out'", [items.overlap])).rows[0].n).toBe(1);
    expect(await reservationRow(reservations.overlap)).toEqual({ status: "fulfilled", state: "completed" });

    // OPEN contract item (docs/handover-s2-09.md, C7): S2-02 covers only
    // status = 'confirmed', so once handover marks a reservation fulfilled, an
    // overlapping reservation CAN be confirmed. Recorded as observed with LJ's
    // actual migration; update this expectation if S2-02 is extended to fulfilled.
    await expect(attempt("update public.reservations set status = 'confirmed' where id = $1", [overlapSecondReservation])).resolves.toBe("accepted");
    // Handover still cannot hand the item out twice: the active loan blocks it.
    await expect(submit(overlapSecondReservation, input)).rejects.toMatchObject({ status: 409, message: "This equipment is already on loan." });
    expect(await loansFor(overlapSecondReservation)).toHaveLength(0);
    expect(await itemStatus(items.overlap)).toBe("checked_out");
  });

  it("race: another connection's cancellation after checkout is rejected by C3 (handover unfinished); the handover then completes with no undo", async ({ skip }) => {
    // C3 lives in LJ's S2-01_reservation_status_protection.sql (PR #28), applied
    // after S2-09 in production order. Without it this race is not protected,
    // so the case only runs where that real migration is installed.
    const c3Installed = (await admin.query("select 1 from pg_trigger where tgname = 'reservations_protect_status_transition' and tgrelid = 'public.reservations'::regclass")).rows.length > 0;
    if (!c3Installed) skip("requires LJ's C3 reservation status protection (PR #28)");
    const item = items.finalCancel, reservation = reservations.finalCancel;
    let raced: unknown = "not attempted";
    // Between checkout and the final loan transaction the durable plan is
    // 'applied'; another writer tries to cancel the reservation.
    hooks.afterApply = async () => {
      raced = await attempt("update public.reservations set status = 'cancelled' where id = $1", [reservation]).catch((error: unknown) => error);
    };
    const result = await submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) });
    expect(raced).toMatchObject({ code: "23514", constraint: "reservations_handover_status_protected" });
    expect(result.status).toBe("checked_out");
    expect(await itemStatus(item)).toBe("checked_out");
    expect(await reservationRow(reservation)).toEqual({ status: "fulfilled", state: "completed" });
    const loans = await loansFor(reservation);
    expect(loans).toHaveLength(1);
    expect(loans[0].id).toBe(result.loanId);
    const pickup = await pickupFor(result.loanId);
    expect(pickup).toHaveLength(6);
    expect(pickup.map(row => row.kit_component_id)).toEqual([null, ...componentIds(item)]);
    expect((await admin.query("select count(*)::int as n from public.condition_records where item_id = $1", [item])).rows[0].n).toBe(6);
    // Exactly one checkout and no compensation.
    const history = await admin.query<{ new_status: string; request_key: string }>("select new_status, request_key from public.equipment_status_history where item_id = $1 order by id", [item]);
    expect(history.rows.map(r => r.new_status)).toEqual(["checked_out"]);
    expect(history.rows.some(r => r.request_key?.endsWith(":undo"))).toBe(false);
  });

  it("race: another connection's overlapping confirmed reservation during handover is refused by S2-02; the handover completes", async () => {
    const item = items.finalOverlap, reservation = reservations.finalOverlap;
    let raced: unknown = "not attempted";
    // Between checkout and the final loan transaction (the window the final
    // re-verification protects), another writer tries to commit an overlapping booking.
    hooks.afterApply = async () => {
      raced = await attempt("insert into public.reservations (id, item_id, borrower_id, lab_id, start_at, end_at, status) values ($1, $2, $3, $4, now() - interval '10 minutes', now() + interval '1 day', 'confirmed')",
        [id("949"), item, borrowerId, labId]).catch((error: unknown) => error);
    };
    const result = await submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) });
    expect(raced).toMatchObject(S2_02_REJECTION);
    expect((await admin.query("select 1 from public.reservations where id = $1", [id("949")])).rows).toHaveLength(0);
    expect(result.status).toBe("checked_out");
    expect(await loansFor(reservation)).toHaveLength(1);
    expect(await reservationRow(reservation)).toEqual({ status: "fulfilled", state: "completed" });
    expect((await admin.query<{ new_status: string }>("select new_status from public.equipment_status_history where item_id = $1 order by id", [item])).rows.map(r => r.new_status)).toEqual(["checked_out"]);
  });

  it("identity: an inactive borrower profile (via the restricted Users role) blocks handover before any Equipment change", async () => {
    await expect(submit(reservations.inactive, { studentConfirmed: true, conditions: kitChecklist(items.inactive) })).rejects.toMatchObject({ status: 409, code: "borrower_unverified" });
    expect(await itemStatus(items.inactive)).toBe("reserved");
    expect(await loansFor(reservations.inactive)).toHaveLength(0);
    expect((await admin.query("select handover_operation from public.reservations where id = $1", [reservations.inactive])).rows[0].handover_operation).toBeNull();
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items.inactive])).rows[0].n).toBe(0);
  });

  it("interrupted after checkout: durable 'applied' plan, no false success; another assistant finishes it without the browser", async () => {
    hooks.afterApply = async () => { usersDown = true; };
    const conditions = kitChecklist(items.interrupted, (row, i) => i === 0 ? { ...row, conditionStatus: "missing", notes: "Charger not in the case" } : row);
    await expect(submit(reservations.interrupted, { studentConfirmed: true, acknowledgedMissing: [componentIds(items.interrupted)[0]], conditions })).rejects.toMatchObject({ status: 503, code: "handover_incomplete" });
    usersDown = false;
    expect(await itemStatus(items.interrupted)).toBe("checked_out");
    expect(await loansFor(reservations.interrupted)).toHaveLength(0);
    const plan = (await admin.query("select handover_operation as op from public.reservations where id = $1", [reservations.interrupted])).rows[0].op;
    expect(plan).toMatchObject({ state: "applied", actor: assistantId });
    expect(plan.conditions).toHaveLength(6);
    // Unfinished ('applied') handover: cancellation is blocked.
    expect(await cancelDuringHandover(reservations.interrupted)).toBe("blocked");
    expect(await reservationRow(reservations.interrupted)).toEqual({ status: "confirmed", state: "applied" });
    const result = await recoverHandover(reservations.interrupted, otherAssistant, ports);
    expect(await reservationRow(reservations.interrupted)).toEqual({ status: "fulfilled", state: "completed" });
    expect(result.status).toBe("checked_out");
    const pickup = await pickupFor(result.loanId);
    expect(pickup).toHaveLength(6);
    expect(pickup.every(row => row.recorded_by === assistantId)).toBe(true);
    // Recovery reused the ORIGINAL saved ID check (not the recovering assistant).
    const [loan] = await loansFor(reservations.interrupted);
    expect(loan.university_id_verified_by).toBe(assistantId);
    expect(loan.university_id_verified_at.toISOString()).toBe(plan.result.universityIdVerifiedAt);
    expect(pickup.find(row => row.kit_component_id === componentIds(items.interrupted)[0])).toMatchObject({ condition_status: "missing", notes: "Charger not in the case" });
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items.interrupted])).rows[0].n).toBe(1);
  });

  it("component membership changed in Equipment after checkout: no stale records, checkout undone", async () => {
    hooks.afterApply = async () => {
      await admin.query("insert into public.kit_components (id, kit_item_id, lab_id, component_name) values ($1, $2, $3, 'Spare battery')", [id("935c8"), items.componentChange, labId]);
    };
    await expect(submit(reservations.componentChange, { studentConfirmed: true, conditions: kitChecklist(items.componentChange) }))
      .rejects.toMatchObject({ status: 409, message: "The equipment's component list changed. Reload the checklist and check it again." });
    expect(await itemStatus(items.componentChange)).toBe("reserved");
    expect(await loansFor(reservations.componentChange)).toHaveLength(0);
    expect((await admin.query("select count(*)::int as n from public.condition_records where item_id = $1", [items.componentChange])).rows[0].n).toBe(0);
    const history = await admin.query<{ new_status: string }>("select new_status from public.equipment_status_history where item_id = $1 order by id", [items.componentChange]);
    expect(history.rows.map(row => row.new_status)).toEqual(["checked_out", "reserved"]);
  });

  it("A2: an Available item changed by another writer after validation is rejected by Equipment; no loan, no duplicate checkout", async () => {
    hooks.beforeApply = async () => {
      const client = await equipmentPool.connect();
      try { await updateEquipmentStatus(client, items.availableRace, "under_maintenance", otherAssistantId, labId, "Independent change before checkout", { expectedStatus: ["available"] }); }
      finally { client.release(); }
    };
    await expect(submit(reservations.availableRace, { studentConfirmed: true, conditions: kitChecklist(items.availableRace) })).rejects.toMatchObject({ status: 409, code: "equipment_rejected" });
    expect(await itemStatus(items.availableRace)).toBe("under_maintenance");
    expect(await loansFor(reservations.availableRace)).toHaveLength(0);
    const history = await admin.query<{ new_status: string }>("select new_status from public.equipment_status_history where item_id = $1 order by id", [items.availableRace]);
    expect(history.rows.map(row => row.new_status)).toEqual(["under_maintenance"]);
  });

  it.each([
    ["a lab assistant (not a student)", "nonStudent"],
    ["a student of another lab", "otherLab"],
    ["an inactive student", "inactive"],
  ] as const)("borrower eligibility (real Users data): %s is refused before any Equipment change", async (_name, key) => {
    await expect(submit(reservations[key], { studentConfirmed: true, conditions: kitChecklist(items[key]) })).rejects.toMatchObject({ status: 409, code: "borrower_unverified" });
    expect(await itemStatus(items[key])).toBe("reserved");
    expect(await loansFor(reservations[key])).toHaveLength(0);
    expect((await admin.query("select handover_operation from public.reservations where id = $1", [reservations[key]])).rows[0].handover_operation).toBeNull();
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items[key]])).rows[0].n).toBe(0);
  });

  it("no physical university-ID check: 400 and nothing is read or written; the ID check never replaces confirmation", async () => {
    await expect(submit(reservations.noIdCheck, { universityIdVerified: false, studentConfirmed: true, conditions: kitChecklist(items.noIdCheck) })).rejects.toMatchObject({ status: 400, code: "id_verification_required" });
    await expect(submit(reservations.noIdCheck, { studentConfirmed: false, conditions: kitChecklist(items.noIdCheck) })).rejects.toMatchObject({ status: 400, code: "student_confirmation_required" });
    expect(await itemStatus(items.noIdCheck)).toBe("reserved");
    expect(await loansFor(reservations.noIdCheck)).toHaveLength(0);
    expect((await admin.query("select handover_operation from public.reservations where id = $1", [reservations.noIdCheck])).rows[0].handover_operation).toBeNull();
  });

  it("confirmed dates edited by another connection after checkout -> 409, Reserved restored, no loan", async () => {
    hooks.afterApply = async () => { await admin.query("update public.reservations set end_at = end_at + interval '1 day' where id = $1", [reservations.dateEdit]); };
    await expect(submit(reservations.dateEdit, { studentConfirmed: true, conditions: kitChecklist(items.dateEdit) }))
      .rejects.toMatchObject({ status: 409, code: "handover_conflict", message: "The reservation changed during handover. Reload and check it again." });
    expect(await itemStatus(items.dateEdit)).toBe("reserved");
    expect(await loansFor(reservations.dateEdit)).toHaveLength(0);
    const history = await admin.query<{ new_status: string }>("select new_status from public.equipment_status_history where item_id = $1 order by id", [items.dateEdit]);
    expect(history.rows.map(row => row.new_status)).toEqual(["checked_out", "reserved"]);
  });

  it("the student confirmation and university-ID check are immutable for the restricted Loans role; Return-style updates still work", async () => {
    const [loan] = await loansFor(reservations.tc34);
    expect(loan.university_id_verified_by).toBe(assistantId);
    // Migration 007 removes evidence UPDATE privileges entirely; the S2-09
    // trigger remains a second line of defence and is verified as owner in SQL.
    await expect(loansPool.query("update public.loans set university_id_verified_at = null, university_id_verified_by = null where id = $1", [loan.id])).rejects.toMatchObject({ code: "42501" });
    await expect(loansPool.query("update public.loans set university_id_verified_by = $2 where id = $1", [loan.id, otherAssistantId])).rejects.toMatchObject({ code: "42501" });
    await expect(loansPool.query("update public.loans set student_confirmed_at = null where id = $1", [loan.id])).rejects.toMatchObject({ code: "42501" });
    await expect(loansPool.query("update public.loans set return_operation = return_operation where id = $1", [loan.id])).resolves.toBeDefined();
  });

  it("the restricted Loans role cannot bypass custody protections", async () => {
    const [loan] = await loansFor(reservations.tc34);
    await expect(loansPool.query("update public.condition_records set notes = 'edited' where loan_id = $1", [loan.id])).rejects.toMatchObject({ code: "42501" });
    await expect(loansPool.query("delete from public.condition_records where loan_id = $1", [loan.id])).rejects.toMatchObject({ code: "42501" });
    await expect(loansPool.query("delete from public.loans where id = $1", [loan.id])).rejects.toMatchObject({ code: "42501" });
    // Remove LJ's real S2-01 status grant to verify restricted-role denial, then restore it.
    await revokeReservationStatus();
    try { await expect(loansPool.query("update public.reservations set status = 'cancelled' where id = $1", [reservations.tc34])).rejects.toMatchObject({ code: "42501" }); }
    finally { await grantReservationStatus(); }
    await expect(loansPool.query("insert into public.loans (item_id, borrower_id, lab_id, due_date) values ($1, $2, $3, now() + interval '1 day')", [items.tc35, borrowerId, labId])).rejects.toMatchObject({ code: "42501" });
    // RLS: a confirmed loan without the assistant's ID check is refused too.
    await expect(loansPool.query("insert into public.loans (item_id, borrower_id, lab_id, due_date, student_confirmed_at) values ($1, $2, $3, now() + interval '1 day', now())", [items.tc35, borrowerId, labId])).rejects.toMatchObject({ code: "42501" });
    await expect(equipmentPool.query("select student_confirmed_at from public.loans")).rejects.toMatchObject({ code: "42501" });
  });

  // ---- PO decision: fulfilment is atomic with the loan and pickup records ----

  it("fulfilment refused in the final transaction (status permission removed after checkout): loan and pickup records roll back with it; checkout undone; then cancellation may resume", async () => {
    const item = items.fulfilRevoke, reservation = reservations.fulfilRevoke;
    hooks.afterApply = async () => { await revokeReservationStatus(); };
    try {
      await expect(submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) })).rejects.toMatchObject({ status: 503, code: "handover_rolled_back" });
    } finally { await grantReservationStatus(); }
    expect(await reservationRow(reservation)).toEqual({ status: "confirmed", state: "compensated" });
    expect(await loansFor(reservation)).toHaveLength(0);
    expect((await admin.query("select count(*)::int as n from public.condition_records where item_id = $1", [item])).rows[0].n).toBe(0);
    expect(await itemStatus(item)).toBe("reserved");
    const history = await admin.query<{ new_status: string; request_key: string }>("select new_status, request_key from public.equipment_status_history where item_id = $1 order by id", [item]);
    expect(history.rows.map(r => r.new_status)).toEqual(["checked_out", "reserved"]);
    // Only a CONFIRMED rollback ('compensated') releases the cancellation restriction.
    expect(await cancelDuringHandover(reservation)).toBe("cancelled");
    expect((await reservationRow(reservation)).status).toBe("cancelled");
  });

  it("final COMMIT fails (test-only deferred fault trigger): no fulfilled reservation without its loan and records; outcome uncertain; recovery fulfils all together", async () => {
    const item = items.commitFault, reservation = reservations.commitFault;
    // Test-only fault injection: raises at COMMIT, after the loan, pickup records and fulfilment were written.
    await admin.query(`create or replace function public.s209_test_commit_fault() returns trigger language plpgsql as $$
      begin raise exception 'S2-09 synthetic COMMIT fault'; end; $$`);
    await admin.query(`create constraint trigger s209_test_commit_fault after update on public.reservations
      deferrable initially deferred for each row when (new.id = '${reservation}'::uuid and new.status = 'fulfilled')
      execute function public.s209_test_commit_fault()`);
    try {
      await expect(submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) })).rejects.toMatchObject({ code: "handover_state_uncertain" });
    } finally {
      await admin.query("drop trigger s209_test_commit_fault on public.reservations");
      await admin.query("drop function public.s209_test_commit_fault()");
    }
    expect(await reservationRow(reservation)).toEqual({ status: "confirmed", state: "applied" });
    expect(await loansFor(reservation)).toHaveLength(0);
    expect((await admin.query("select count(*)::int as n from public.condition_records where item_id = $1", [item])).rows[0].n).toBe(0);
    expect(await itemStatus(item)).toBe("checked_out");
    // Uncertain/unfinished: cancellation stays blocked (no timeout releases it).
    expect(await cancelDuringHandover(reservation)).toBe("blocked");
    await advisoryLocksReleased();
    const result = await recoverHandover(reservation, actor, ports);
    expect(await reservationRow(reservation)).toEqual({ status: "fulfilled", state: "completed" });
    expect(await loansFor(reservation)).toEqual([expect.objectContaining({ id: result.loanId })]);
    expect(await pickupFor(result.loanId)).toHaveLength(6);
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [item])).rows[0].n).toBe(1);
    // Fulfilled reservations cannot be cancelled.
    expect(await cancelDuringHandover(reservation)).toBe("blocked");
  });

  it("without the S2-01 status permission (S2-09 migration alone): 503 before any plan or Equipment change", async () => {
    await revokeReservationStatus();
    try {
      await expect(submit(reservations.noGrant, { studentConfirmed: true, conditions: kitChecklist(items.noGrant) })).rejects.toMatchObject({ status: 503, code: "reservation_fulfillment_unavailable" });
    } finally { await grantReservationStatus(); }
    expect(await reservationRow(reservations.noGrant)).toEqual({ status: "confirmed", state: null });
    expect(await itemStatus(items.noGrant)).toBe("reserved");
    expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items.noGrant])).rows[0].n).toBe(0);
  });

  it("common per-item lock: a writer holding the SQL-form key 'loans:item:' || item_id blocks handover until it commits", async () => {
    const holder = await admin.connect();
    let settled = false;
    try {
      await holder.query("BEGIN");
      await holder.query("select pg_advisory_xact_lock(hashtextextended('loans:item:' || $1::uuid::text, 0))", [items.itemLock]);
      const pending = submit(reservations.itemLock, { studentConfirmed: true, conditions: kitChecklist(items.itemLock) }).finally(() => { settled = true; });
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(settled).toBe(false);
      expect((await admin.query<{ n: number }>("select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted")).rows[0].n).toBe(1);
      expect((await admin.query("select count(*)::int as n from public.equipment_status_history where item_id = $1", [items.itemLock])).rows[0].n).toBe(0);
      await holder.query("COMMIT");
      expect((await pending).status).toBe("checked_out");
    } finally { holder.release(); }
    expect(await reservationRow(reservations.itemLock)).toEqual({ status: "fulfilled", state: "completed" });
  });

  it("cancellation is blocked during handover and after fulfillment", async () => {
    const item = items.cancelContract, reservation = reservations.cancelContract;
    let during: string | undefined;
    hooks.afterApply = async () => { during = await cancelDuringHandover(reservation); };
    await submit(reservation, { studentConfirmed: true, conditions: kitChecklist(item) });
    expect(during).toBe("blocked");
    expect(await reservationRow(reservation)).toEqual({ status: "fulfilled", state: "completed" });
    expect(await cancelDuringHandover(reservation)).toBe("blocked");
  });
});

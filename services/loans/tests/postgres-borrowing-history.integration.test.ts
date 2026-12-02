import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, describe, vi } from "vitest";
import { type BorrowingHistoryRecord, type OwnLoanRecord, type ProfileRole } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import { GET as getHistory } from "../app/loans/history/route";
import { GET as getMyLoans } from "../app/loans/mine/route";
import { GET as getItemLabels } from "../../equipment/app/items/batch/route";
import { GET as getBorrowerNames } from "../../users/app/profiles/batch/route";

vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => loans }));
vi.mock("../../equipment/lib/db", () => ({ getDatabasePool: () => equipment }));
vi.mock("../../users/lib/db", () => ({ getDatabasePool: () => users }));

const databaseUrl = process.env.UNITRACK_TEST_DATABASE_URL;
const testSecret = "synthetic-postgres-history-test";
const fixture = randomUUID();
const [studentA, studentB, outsider, assistant, manager] = Array.from({ length: 5 }, () => randomUUID());
const [lateLoan, openLoan, overdueLoan, onTimeLoan, otherLoan] = Array.from({ length: 5 }, () => randomUUID());
const [kit, tripod, meter, recorder, otherItem, component] = Array.from({ length: 6 }, () => randomUUID());
const checkout = "2025-01-02T10:00:00.000Z";
const due = "2025-01-04T10:00:00.000Z";
const returned = "2025-01-05T10:00:00.000Z";
let lab: number;
let otherLab: number;
let admin: Pool;
let loans: Pool;
let equipment: Pool;
let users: Pool;

async function request(path: string, sub: string, role: ProfileRole, labId = lab) {
  const url = new URL(path, "http://history.test");
  url.searchParams.set("borrowerId", outsider);
  url.searchParams.set("labId", String(otherLab));
  const token = await signInternalToken({ kind: "user", sub, role, lab_id: labId, rid: "history-postgres" }, testSecret);
  return new Request(url, { headers: { Authorization: "Bearer " + token, "X-Lab-Id": String(otherLab) } });
}

async function seed() {
  const db = await admin.connect();
  try {
    await db.query("BEGIN");
    const addLab = async (suffix: string) => (await db.query<{id: number}>(
      "INSERT INTO public.labs (code, name) VALUES ($1, $2) RETURNING id",
      [`HISTORY-${fixture.slice(0, 8)}-${suffix}`, "History fixture laboratory"],
    )).rows[0].id;
    lab = await addLab("A");
    otherLab = await addLab("B");
    const { rows: [category] } = await db.query<{id: number}>(
      "INSERT INTO public.equipment_categories (name) VALUES ($1) RETURNING id", ["History " + fixture],
    );
    for (const [id, name, role, labId] of [
      [studentA, "History Student A", "student", lab], [studentB, "History Student B", "student", lab],
      [outsider, "History Other Lab", "student", otherLab], [assistant, "History Assistant", "lab_assistant", lab],
      [manager, "History Manager", "lab_manager", lab],
    ] as const) {
      await db.query("INSERT INTO auth.users (id) VALUES ($1)", [id]);
      await db.query("INSERT INTO public.profiles (id, full_name, university_email, role, lab_id) VALUES ($1, $2, $3, $4, $5)",
        [id, name, "unitrack-local-test-" + id + "@mail.aub.edu", role, labId]);
    }
    for (const [id, name, labId] of [
      [kit, "Field kit", lab], [tripod, "Tripod", lab], [meter, "Meter", lab],
      [recorder, "Recorder", lab], [otherItem, "Other lab equipment", otherLab],
    ] as const) {
      await db.query("INSERT INTO public.equipment_items (id, asset_code, name, category_id, lab_id) VALUES ($1, $2, $3, $4, $5)",
        [id, "HISTORY-" + id, name, category.id, labId]);
    }
    await db.query("INSERT INTO public.kits (item_id, lab_id) VALUES ($1, $2)", [kit, lab]);
    await db.query(
      "INSERT INTO public.kit_components (id, kit_item_id, lab_id, component_name, is_active) VALUES ($1, $2, $3, 'Field lead', false)",
      [component, kit, lab],
    );
    for (const params of [
      [openLoan, tripod, studentA, lab, "2025-01-03T10:00:00Z", "2099-01-01T00:00:00Z", null],
      [lateLoan, kit, studentA, lab, checkout, due, returned],
      [overdueLoan, meter, studentB, lab, "2025-01-01T10:00:00Z", due, null],
      [onTimeLoan, recorder, studentB, lab, "2024-12-31T10:00:00Z", due, due],
      [otherLoan, otherItem, outsider, otherLab, checkout, due, returned],
    ]) {
      await db.query(
        "INSERT INTO public.loans (id, item_id, borrower_id, lab_id, borrowed_at, due_date, returned_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        params,
      );
    }
    for (const [loan, item, part, labId, phase, status, note, at] of [
      [lateLoan, kit, null, lab, "pickup", "good", "Case intact when issued", checkout],
      [lateLoan, kit, component, lab, "pickup", "good", "Power lead included at handover", checkout],
      [lateLoan, kit, component, lab, "return", "missing", "Power lead absent on return", returned],
      [lateLoan, kit, null, lab, "inspection", "good", "Later inspection is a separate event", returned],
      [otherLoan, otherItem, null, otherLab, "return", "damaged", "Other lab private note", returned],
    ] as const) {
      await db.query(
        "INSERT INTO public.condition_records (loan_id, item_id, kit_component_id, lab_id, phase, condition_status, notes, recorded_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [loan, item, part, labId, phase, status, note, at],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

describe.skipIf(!databaseUrl)("borrowing history with disposable PostgreSQL and restricted service roles", () => {
  beforeAll(async () => {
    const port = Number(process.env.UNITRACK_LOCAL_TEST_PORT ?? "55433");
    const expected = new URL(`postgresql://127.0.0.1:${port}/unitrack_test`);
    expected.username = "unitrack_local_test";
    expected.password = "local_test_only";
    if (databaseUrl !== expected.href) throw new Error("Borrowing history integration tests require the disposable harness.");
    const pool = (role: string) => new Pool({ connectionString: databaseUrl, options: "-c role=unitrack_" + role + "_service" });
    admin = new Pool({ connectionString: databaseUrl });
    loans = pool("loans");
    equipment = pool("equipment");
    users = pool("users");
    vi.stubEnv("INTERNAL_JWT_SECRET", testSecret);
    await seed();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await Promise.all([admin?.end(), loans?.end(), equipment?.end(), users?.end()]);
  });

  it("gives each student only their own current and past loans despite forged borrower or lab inputs", async () => {
    for (const [student, own] of [[studentA, [openLoan, lateLoan]], [studentB, [overdueLoan, onTimeLoan]]] as const) {
      const response = await getMyLoans(await request("/loans/mine", student, "student"));
      expect(response.status).toBe(200);
      const data: OwnLoanRecord[] = await response.json();
      expect(data.map(row => row.id)).toEqual(own);
      expect(data.every(row => row.borrower_id === student && row.lab_id === lab)).toBe(true);
      expect(await getHistory(await request("/loans/history", student, "student"))).toHaveProperty("status", 403);
    }
  });

  it.each(["lab_assistant", "lab_manager"] as const)("gives %s all and only their lab's loan and custody history", async role => {
    const response = await getHistory(await request("/loans/history", role === "lab_manager" ? manager : assistant, role));
    expect(response.status).toBe(200);
    const data: BorrowingHistoryRecord[] = await response.json();
    expect(data.map(row => [row.id, row.status])).toEqual([
      [openLoan, "active"], [lateLoan, "returned_late"], [overdueLoan, "overdue"], [onTimeLoan, "returned"],
    ]);
    expect(data.every(row => row.lab_id === lab)).toBe(true);
    expect(data[0]).toMatchObject({ returnConditions: [], returned_at: null });
    expect(data[1]).toMatchObject({
      item_id: kit, borrower_id: studentA, borrowed_at: checkout, due_date: due, returned_at: returned,
      returnConditions: [{ kitComponentId: component, conditionStatus: "missing", notes: "Power lead absent on return" }],
    });
    expect(data[1].pickupConditions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kitComponentId: null, notes: "Case intact when issued" }),
      expect.objectContaining({ kitComponentId: component, conditionStatus: "good", notes: "Power lead included at handover" }),
    ]));
    expect(data[1].pickupConditions).toHaveLength(2);
    expect(data[3]).toMatchObject({ pickupConditions: [], returnConditions: [] });
  });

  it("resolves only same-lab equipment, inactive component labels and borrower names with restricted logins", async () => {
    const items = await getItemLabels(await request(
      `/items/batch?include=history-labels&ids=${kit},${otherItem}`, manager, "lab_manager",
    ));
    expect(items.status).toBe(200);
    expect(await items.json()).toEqual([{
      id: kit, name: "Field kit", asset_code: "HISTORY-" + kit, lab_id: lab,
      components: [{ id: component, component_name: "Field lead" }],
    }]);
    const names = await getBorrowerNames(await request(`/profiles/batch?ids=${studentA},${outsider}`, assistant, "lab_assistant"));
    expect(names.status).toBe(200);
    expect(await names.json()).toEqual([{ id: studentA, full_name: "History Student A" }]);
  });

  it("preserves stored history and requires no ownership, cross-service grants or history mutation privileges", async () => {
    const snapshot = () => admin.query(
      "SELECT to_jsonb(l) AS loan, to_jsonb(c) AS condition FROM public.loans l LEFT JOIN public.condition_records c ON c.loan_id = l.id WHERE l.lab_id = $1 ORDER BY l.id, c.id",
      [lab],
    );
    const before = (await snapshot()).rows;
    expect(before).not.toHaveLength(0);
    const response = await getHistory(await request("/loans/history", assistant, "lab_assistant"));
    expect(response.status).toBe(200);
    expect((await snapshot()).rows).toEqual(before);
    const { rows: [access] } = await loans.query(
      `SELECT current_user AS role,
              has_table_privilege('public.condition_records', 'SELECT') AS condition_read,
              has_table_privilege('public.condition_records', 'UPDATE, DELETE') AS condition_mutation,
              has_column_privilege('public.loans', 'borrower_id', 'UPDATE') AS custody_mutation,
              has_table_privilege('public.loans', 'DELETE') AS loan_delete,
              has_table_privilege('public.profiles', 'SELECT') AS profiles_read,
              has_table_privilege('public.kit_components', 'SELECT') AS components_read`,
    );
    expect(access).toEqual({
      role: "unitrack_loans_service", condition_read: true, condition_mutation: false, custody_mutation: false,
      loan_delete: false, profiles_read: false, components_read: false,
    });
  });
});

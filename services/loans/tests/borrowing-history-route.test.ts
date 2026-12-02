import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isBorrowingHistoryRecord, type InternalIdentity, type UserIdentity } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import * as history from "../app/loans/history/route";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const testSecret = "synthetic-history-route-test";
const actor: UserIdentity = {
  kind: "user", role: "lab_assistant", sub: "00000000-0000-4000-8000-000000000001",
  lab_id: 7, rid: "borrowing-history",
};
const row = {
  id: "00000000-0000-4000-8000-000000000002", item_id: "00000000-0000-4000-8000-000000000003",
  borrower_id: "00000000-0000-4000-8000-000000000004", lab_id: 7,
  borrowed_at: new Date("2027-01-01T10:00:00Z"), due_date: new Date("2027-01-02T10:00:00Z"),
  returned_at: new Date("2027-01-02T10:00:01Z"),
};
const pickup = {
  condition_id: "00000000-0000-4000-8000-000000000005", phase: "pickup", kit_component_id: null,
  condition_status: "good", notes: "Handover note", recorded_at: row.borrowed_at,
};
const returned = {
  ...pickup, phase: "return", condition_status: "missing", notes: "Kit lead missing at return",
  condition_id: "00000000-0000-4000-8000-000000000006",
  kit_component_id: "00000000-0000-4000-8000-000000000007", recorded_at: row.returned_at,
};

async function request(identity?: InternalIdentity, method = "GET") {
  const headers = new Headers({ "X-Lab-Id": "99", "X-Borrower-Id": actor.sub });
  if (identity) headers.set("Authorization", "Bearer " + await signInternalToken(identity, testSecret));
  return new Request("http://loans.test/loans/history?labId=99&borrowerId=" + actor.sub, { headers, method });
}

beforeEach(() => {
  query.mockReset();
  vi.stubEnv("INTERNAL_JWT_SECRET", testSecret);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(row.due_date);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it.each(["lab_assistant", "lab_manager"] as const)("uses the signed lab for %s, with no borrower override", async role => {
  query.mockResolvedValue({ rows: [{ ...row, ...pickup }, { ...row, ...returned }] });
  const response = await history.GET(await request({ ...actor, role }));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const [sql, values] = query.mock.calls[0];
  expect(values).toEqual([actor.lab_id]);
  expect(sql).toMatch(/WHERE l\.lab_id = \$1\s+ORDER BY l\.borrowed_at DESC, l\.id/);
  expect(sql).toContain("c.loan_id = l.id AND c.item_id = l.item_id AND c.lab_id = l.lab_id");
  expect(sql).toContain("c.phase = 'return' AND l.returned_at IS NOT NULL");
  expect(sql).toMatch(/^SELECT\b/);
  expect(query).toHaveBeenCalledTimes(1);
  const records = await response.json();
  expect(records.every(isBorrowingHistoryRecord)).toBe(true);
  expect(records).toEqual([{
    id: row.id, item_id: row.item_id, borrower_id: row.borrower_id, lab_id: actor.lab_id,
    borrowed_at: row.borrowed_at.toISOString(), due_date: row.due_date.toISOString(),
    returned_at: row.returned_at.toISOString(), status: "returned_late",
    pickupConditions: [{
      id: pickup.condition_id, kitComponentId: null, conditionStatus: "good", notes: pickup.notes,
      recordedAt: pickup.recorded_at.toISOString(),
    }],
    returnConditions: [{
      id: returned.condition_id, kitComponentId: returned.kit_component_id, conditionStatus: "missing",
      notes: returned.notes, recordedAt: returned.recorded_at.toISOString(),
    }],
  }]);
});

it.each([
  { due: row.due_date, at: null, status: "active" },
  { due: new Date("2027-01-02T09:00:00Z"), at: null, status: "overdue" },
  { due: row.due_date, at: row.due_date, status: "returned" },
])("reports $status without inventing missing evidence", async ({ due, at, status }) => {
  query.mockResolvedValue({ rows: [{ ...row, due_date: due, returned_at: at, condition_id: null }] });
  expect(await (await history.GET(await request(actor))).json()).toEqual([expect.objectContaining({
    status, returned_at: at?.toISOString() ?? null, pickupConditions: [], returnConditions: [],
  })]);
});

it("returns an empty history for a lab with no loans", async () => {
  query.mockResolvedValue({ rows: [] });
  expect(await (await history.GET(await request(actor))).json()).toEqual([]);
});

it("rejects anonymous, student, professor and service identities before database access", async () => {
  expect((await history.GET(await request())).status).toBe(401);
  for (const role of ["student", "professor"] as const) {
    expect((await history.GET(await request({ ...actor, role }))).status).toBe(403);
  }
  expect((await history.GET(await request({
    kind: "service", sub: "gateway", role: "service", lab_id: null, rid: "service",
  }))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("exports only the GET route handler", () => {
  expect(Object.keys(history)).toEqual(["GET"]);
});

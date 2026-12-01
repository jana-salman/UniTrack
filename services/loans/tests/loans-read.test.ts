import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InternalIdentity, UserIdentity } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import { GET } from "../app/loans/mine/route";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const secret = "public-dummy-test-secret-not-for-deployment";
const student: UserIdentity = { kind: "user", sub: "11111111-1111-4111-8111-111111111111", role: "student", lab_id: 7, rid: "loan-read" };
const other = "22222222-2222-4222-8222-222222222222";
const now = "2027-01-02T12:00:00.000Z";
const row = {
  id: "33333333-3333-4333-8333-333333333333", item_id: "44444444-4444-4444-8444-444444444444",
  borrower_id: student.sub, lab_id: student.lab_id,
  borrowed_at: new Date("2027-01-01T12:00:00.000Z"), due_date: new Date(now), returned_at: null as Date | null,
};

async function request(identity?: InternalIdentity) {
  const headers = new Headers({ "X-Borrower-Id": other, "X-Lab-Id": "99" });
  if (identity) headers.set("Authorization", "Bearer " + await signInternalToken(identity, secret));
  return new Request(`http://loans.test/loans/mine?borrowerId=${other}&labId=99`, { headers });
}

beforeEach(() => {
  query.mockReset();
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("uses the signed borrower and lab, preserving the checkout and due dates", async () => {
  const rows = [row, { ...row, borrower_id: other }, { ...row, lab_id: 99 }];
  query.mockImplementation(async (sql: string, [borrower, lab]: [string, number]) => {
    expect(sql).toMatch(/SELECT id, item_id, borrower_id, lab_id, borrowed_at, due_date, returned_at\s+FROM public\.loans/);
    expect(sql).toMatch(/WHERE borrower_id = \$1 AND lab_id = \$2/);
    return { rows: rows.filter(entry => entry.borrower_id === borrower && entry.lab_id === lab) };
  });
  const response = await GET(await request(student));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("X-Request-Id")).toBe(student.rid);
  expect(await response.json()).toEqual([{
    ...row, borrowed_at: row.borrowed_at.toISOString(), due_date: now, status: "active",
  }]);
});

it.each([
  { due: "2027-01-02T11:59:59.999Z", returned: null, status: "overdue" },
  { due: "2027-01-02T11:00:00.000Z", returned: "2027-01-02T11:00:00.000Z", status: "returned" },
  { due: "2027-01-02T11:00:00.000Z", returned: now, status: "returned_late" },
])("derives $status from the loan timestamps", async ({ due, returned, status }) => {
  query.mockResolvedValue({ rows: [{ ...row, due_date: new Date(due), returned_at: returned ? new Date(returned) : null }] });
  const response = await GET(await request(student));
  expect(await response.json()).toEqual([expect.objectContaining({ due_date: due, returned_at: returned, status })]);
});

it("returns an empty list for a student without loans", async () => {
  query.mockResolvedValue({ rows: [] });
  expect(await (await GET(await request(student))).json()).toEqual([]);
});

it("rejects requests without a signed user before querying", async () => {
  expect((await GET(await request())).status).toBe(401);
  expect((await GET(await request({ kind: "service", sub: "gateway", role: "service", lab_id: null, rid: "service-read" }))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it.each(["lab_assistant", "lab_manager", "professor"] as const)("rejects %s before querying", async role => {
  expect((await GET(await request({ ...student, role }))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

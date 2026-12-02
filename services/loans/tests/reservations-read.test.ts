import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UserIdentity } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import { GET } from "../app/reservations/route";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const secret = "public-dummy-test-secret-not-for-deployment";
const actor: UserIdentity = { kind: "user", sub: "11111111-1111-4111-8111-111111111111", role: "student", lab_id: 7, rid: "reservation-read" };
const other = "22222222-2222-4222-8222-222222222222";
const fixture = {
  id: "33333333-3333-4333-8333-333333333333", item_id: "44444444-4444-4444-8444-444444444444",
  borrower_id: actor.sub, lab_id: actor.lab_id, status: "fulfilled",
  start_at: new Date("2027-01-01T12:00:00Z"), end_at: new Date("2027-01-02T12:00:00Z"),
};

async function request(identity?: UserIdentity) {
  const headers = new Headers({ "X-Borrower-Id": other, "X-Lab-Id": "99", "X-Role": "student" });
  if (identity) headers.set("Authorization", "Bearer " + await signInternalToken(identity, secret));
  return new Request(`http://loans.test/reservations?borrowerId=${other}&labId=99`, { headers });
}

beforeEach(() => {
  query.mockReset();
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
});
afterEach(() => vi.unstubAllEnvs());

it("selects only the signed Student's reservations in their signed lab", async () => {
  const data = [{ ...fixture, status: "confirmed", blocked: true }, { ...fixture, id: "other-student", borrower_id: other }, { ...fixture, id: "other-lab", lab_id: 99 }];
  query.mockImplementation(async (sql: string, [borrower, lab]: [string, number]) => {
    expect(sql).toMatch(/WHERE borrower_id = \$1 AND lab_id = \$2/);
    expect(sql).toMatch(/ORDER BY start_at DESC, id/);
    expect(sql).toContain("AS blocked");
    return { rows: data.filter(row => row.borrower_id === borrower && row.lab_id === lab) };
  });
  const response = await GET(await request(actor));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("X-Request-Id")).toBe(actor.rid);
  expect(query).toHaveBeenCalledExactlyOnceWith(expect.any(String), [actor.sub, actor.lab_id]);
  expect(await response.json()).toEqual([{
    ...fixture, status: "confirmed", canCancel: false, start_at: fixture.start_at.toISOString(), end_at: fixture.end_at.toISOString(),
  }]);
});

it("returns an empty list for a Student with no matching reservations", async () => {
  query.mockResolvedValue({ rows: [] });
  const response = await GET(await request(actor));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([]);
});

it("rejects an unsigned request before querying the database", async () => {
  expect((await GET(await request())).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it.each(["lab_assistant", "lab_manager", "professor"] as const)("rejects a signed %s before querying the database", async role => {
  expect((await GET(await request({ ...actor, role }))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

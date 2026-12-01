import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signInternalToken } from "@unitrack/internal-auth";
import { GET } from "../app/profiles/student-search/route";

vi.mock("server-only", () => ({}));
const query = vi.hoisted(() => vi.fn());
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const secret = "local-dashboard-test-secret";
const assistant = { kind: "user", sub: "00000000-0000-4000-8000-000000000001", role: "lab_assistant", lab_id: 7, rid: "student-search-test" } as const;
const student = { id: "00000000-0000-4000-8000-000000000002", full_name: "Maya Haddad", university_email: "private@example.test" };

beforeEach(() => {
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
  query.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

it("searches active students in the authenticated lab and returns only names and IDs", async () => {
  query.mockResolvedValueOnce({ rows: [{ id: assistant.sub, lab_id: 7, full_name: "Fixture Assistant", university_email: "assistant@mail.aub.edu", role: assistant.role, is_active: true }] });
  query.mockResolvedValueOnce({ rows: [student] });
  const token = await signInternalToken(assistant, secret);
  const response = await GET(new Request("http://users.test/profiles/student-search?labId=8&q=Haddad", {
    headers: { Authorization: `Bearer ${token}` },
  }));
  expect(response.status).toBe(200);
  expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining("WHERE lab_id = $1 AND role = 'student' AND is_active"), [7, "Haddad"]);
  expect(await response.json()).toEqual([{ id: student.id, full_name: student.full_name }]);
});

it("rejects a non-assistant before querying the database", async () => {
  const token = await signInternalToken({ ...assistant, role: "student" }, secret);
  const response = await GET(new Request("http://users.test/profiles/student-search?q=Haddad", {
    headers: { Authorization: `Bearer ${token}` },
  }));
  expect(response.status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

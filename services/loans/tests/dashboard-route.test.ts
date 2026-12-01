import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { signInternalToken } from "@unitrack/internal-auth";
import { Pool } from "pg";
import { GET } from "../app/dashboard/route";

vi.mock("server-only", () => ({}));
const query = vi.hoisted(() => vi.fn());
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const secret = "local-dashboard-test-secret";
const identity = { kind: "user", sub: "00000000-0000-4000-8000-000000000001", role: "lab_assistant", lab_id: 7, rid: "dashboard-test" } as const;

beforeEach(() => {
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
  query.mockReset();
  query.mockResolvedValue({ rows: [] });
});
afterEach(() => vi.unstubAllEnvs());

it("rejects missing auth and other roles before reading custody data", async () => {
  const url = "http://loans.test/dashboard";
  expect((await GET(new Request(url))).status).toBe(401);
  const token = await signInternalToken({ ...identity, role: "student" }, secret);
  expect((await GET(new Request(url, { headers: { Authorization: `Bearer ${token}` } }))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("binds all custody reads and return record evidence to the signed laboratory", async () => {
  const token = await signInternalToken(identity, secret);
  const response = await GET(new Request("http://loans.test/dashboard?labId=8&history=1", {
    headers: { Authorization: `Bearer ${token}` },
  }));
  expect(response.status).toBe(200);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("returned_at IS NULL"), [7, true]);
  const [sql] = query.mock.calls[0];
  expect(sql.match(/lab_id = \$1/g)).toHaveLength(3);
  expect(sql).toContain("c.lab_id = r.lab_id");
});

it.runIf(process.env.UNITRACK_TEST_DATABASE_URL)("reads the disposable database using the restricted role and lab scope", async () => {
  const url = "postgresql://unitrack_local_test:local_test_only@127.0.0.1:55433/unitrack_test";
  expect(process.env.UNITRACK_TEST_DATABASE_URL).toBe(url);
  const pool = new Pool({ connectionString: url, options: "-c role=unitrack_loans_service" });
  query.mockImplementation((sql: string, params: unknown[]) => pool.query(sql, params));
  try {
    const requestFor = async (lab_id: number) => {
      const token = await signInternalToken({ ...identity, lab_id }, secret);
      return GET(new Request("http://loans.test/dashboard?labId=7001&history=1", {
        headers: { Authorization: `Bearer ${token}` },
      }));
    };
    const sameLab = await requestFor(7001);
    expect(sameLab.status).toBe(200);
    expect(await sameLab.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "00000000-0000-4000-8000-000000000201", lab_id: 7001 }),
    ]));
    const otherLab = await requestFor(7999);
    expect(otherLab.status).toBe(200);
    expect(await otherLab.json()).toEqual([]);
  } finally {
    await pool.end();
  }
});

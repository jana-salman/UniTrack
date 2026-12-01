import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyInternalToken } from "@unitrack/internal-auth";
import { AuthorizationError } from "@/lib/auth/errors";
import { GET } from "@/app/api/loans/mine/route";

const { profile } = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/authorization", () => ({ getAuthenticatedProfile: profile }));

const secret = "public-dummy-test-secret-not-for-deployment";
const student = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const item = "33333333-3333-4333-8333-333333333333";
const displayFields = {
  id: "44444444-4444-4444-8444-444444444444", item_id: item,
  borrowed_at: "2027-01-01T12:00:00Z", due_date: "2027-01-02T12:00:00Z",
  returned_at: "2027-01-02T13:00:00Z", status: "returned_late",
};
const loan = { ...displayFields, borrower_id: student, lab_id: 7 };
const request = () => new Request(`http://web.test/api/loans/mine?borrowerId=${other}&labId=99`, {
  headers: { Authorization: "Bearer browser-placeholder", "X-Borrower-Id": other, "X-Lab-Id": "99" },
});

beforeEach(() => {
  profile.mockReset();
  profile.mockResolvedValue({ id: student, role: "student", lab_id: 7 });
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
  vi.stubEnv("LOANS_SERVICE_URL", "http://loans.test");
  vi.stubEnv("EQUIPMENT_SERVICE_URL", "http://equipment.test");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("uses the verified profile, enriches the equipment name, and returns only display fields", async () => {
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    const header = new Headers(init.headers).get("Authorization");
    expect(await verifyInternalToken(header?.slice("Bearer ".length), secret)).toMatchObject({ sub: student, role: "student", lab_id: 7 });
    expect(init.cache).toBe("no-store");
    if (url.hostname === "loans.test") {
      expect(url.href).toBe("http://loans.test/loans/mine");
      return Response.json([{ ...loan, return_operation: { state: "completed" } }]);
    }
    expect(url.href).toBe(`http://equipment.test/items/batch?ids=${item}`);
    return Response.json([{ id: item, lab_id: 7, status: "available", name: "Camera" }]);
  });
  vi.stubGlobal("fetch", fetch);
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual([{ ...displayFields, itemName: "Camera" }]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([{ borrower_id: other }, { lab_id: 99 }, { due_date: "invalid" }])("rejects an out-of-scope or invalid Loans row (%o)", async override => {
  const fetch = vi.fn(async () => Response.json([loan, { ...loan, ...override }]));
  vi.stubGlobal("fetch", fetch);
  expect((await GET(request())).status).toBe(502);
  expect(fetch).toHaveBeenCalledOnce();
});

it("keeps the owned item ID if the label is from a different lab", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => Response.json(url.hostname === "loans.test"
    ? [loan]
    : [{ id: item, lab_id: 99, status: "available", name: "Other lab label" }])));
  expect(await (await GET(request())).json()).toEqual([{ ...displayFields, itemName: null }]);
});

it("returns an empty list without an equipment request", async () => {
  const fetch = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  expect(await (await GET(request())).json()).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
});

it("rejects an anonymous request before contacting either service", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  profile.mockRejectedValue(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
  expect((await GET(request())).status).toBe(401);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["lab_assistant", "professor", "lab_manager"])("rejects a %s before contacting either service", async role => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  profile.mockResolvedValue({ id: other, role, lab_id: 7 });
  expect((await GET(request())).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

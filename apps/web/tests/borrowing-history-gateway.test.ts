import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isBorrowingHistoryEntry } from "@unitrack/contracts";
import { verifyInternalToken } from "@unitrack/internal-auth";
import { AuthorizationError } from "@/lib/auth/errors";
import * as route from "@/app/api/loans/history/route";

const { profile } = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/authorization", () => ({ getAuthenticatedProfile: profile }));

const testSecret = "synthetic-history-gateway-test";
const staffId = "00000000-0000-4000-8000-000000000001";
const borrowerId = "00000000-0000-4000-8000-000000000002";
const unrelatedId = "00000000-0000-4000-8000-000000000003";
const kitId = "00000000-0000-4000-8000-000000000004";
const loanId = "00000000-0000-4000-8000-000000000005";
const componentId = "00000000-0000-4000-8000-000000000006";
const conditionId = "00000000-0000-4000-8000-000000000007";
const borrowedAt = "2027-01-01T09:00:00.000Z";
const dueAt = "2027-01-02T09:00:00.000Z";
const returnedAt = "2027-01-02T09:00:01.000Z";
const condition = {
  id: conditionId, kitComponentId: componentId, conditionStatus: "missing", notes: "Lead was missing", recordedAt: returnedAt,
};
const loan = {
  id: loanId, item_id: kitId, borrower_id: borrowerId, lab_id: 7,
  borrowed_at: borrowedAt, due_date: dueAt, returned_at: returnedAt, status: "returned_late",
  pickupConditions: [], returnConditions: [condition],
};
const fakeKit = { id: kitId, lab_id: 7, name: "Field kit", asset_code: "KIT-1",
  components: [{ id: componentId, component_name: "Power lead" }] };
const request = () => new Request("http://web.test/api/loans/history?labId=99&borrowerId=" + unrelatedId, {
  headers: { "X-Lab-Id": "99", "X-Borrower-Id": unrelatedId },
});

beforeEach(() => {
  profile.mockReset();
  profile.mockResolvedValue({ id: staffId, role: "lab_assistant", lab_id: 7 });
  vi.stubEnv("INTERNAL_JWT_SECRET", testSecret);
  vi.stubEnv("LOANS_SERVICE_URL", "http://loans.test");
  vi.stubEnv("EQUIPMENT_SERVICE_URL", "http://equipment.test");
  vi.stubEnv("USERS_SERVICE_URL", "http://users.test");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each(["lab_assistant", "lab_manager"])("batches approved labels and projects only display fields for %s", async role => {
  profile.mockResolvedValue({ id: staffId, role, lab_id: 7 });
  const fetch = vi.fn(async (url: URL, init: RequestInit) => {
    const token = new Headers(init.headers).get("Authorization")?.slice("Bearer ".length);
    expect(await verifyInternalToken(token, testSecret)).toMatchObject({ sub: staffId, lab_id: 7, role });
    expect(init).toMatchObject({ method: "GET", cache: "no-store" });
    if (url.hostname === "loans.test") {
      expect(url.pathname + url.search).toBe("/loans/history");
      const first = { ...loan, return_operation: { state: "completed" }, returnConditions: [{ ...condition, recorded_by: staffId }] };
      return Response.json([first, { ...loan, id: unrelatedId }]);
    }
    if (url.hostname === "users.test") {
      expect(url.pathname + url.search).toBe("/profiles/batch?ids=" + borrowerId);
      return Response.json([{ id: borrowerId, full_name: "Synthetic borrower", university_email: "hidden field" }]);
    }
    expect(url.pathname + url.search).toBe("/items/batch?include=history-labels&ids=" + kitId);
    return Response.json([fakeKit]);
  });
  vi.stubGlobal("fetch", fetch);
  const response = await route.GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  const data = await response.json();
  expect(data.every(isBorrowingHistoryEntry)).toBe(true);
  expect(data[0]).toEqual({
    id: loanId, item_id: kitId, itemName: fakeKit.name, assetCode: fakeKit.asset_code, borrowerName: "Synthetic borrower",
    borrowed_at: borrowedAt, due_date: dueAt, returned_at: returnedAt, status: "returned_late",
    pickupConditions: [], returnConditions: [{ ...condition, componentName: "Power lead" }],
  });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each([{ lab_id: 99 }, { returned_at: null, status: "active" }, { due_date: "invalid" }])(
  "rejects unscoped or malformed Loans rows before enrichment (%o)", async change => {
    const fetch = vi.fn(async () => Response.json([loan, { ...loan, ...change }]));
    vi.stubGlobal("fetch", fetch);
    expect((await route.GET(request())).status).toBe(502);
    expect(fetch).toHaveBeenCalledOnce();
  },
);

it("keeps history when enrichment is missing or out of scope", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: URL) => Response.json(url.hostname === "loans.test" ? [loan]
    : url.hostname === "users.test" ? [{ id: unrelatedId, full_name: "Out of scope" }] : [{ ...fakeKit, lab_id: 99 }])));
  expect(await (await route.GET(request())).json()).toEqual([expect.objectContaining({
    itemName: null, borrowerName: null, assetCode: null, returnConditions: [{ ...condition, componentName: null }],
  })]);
});

it("returns empty history without further service calls", async () => {
  const fetch = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  expect(await (await route.GET(request())).json()).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
});

it("denies anonymous, student and professor requests before contacting any service", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  profile.mockRejectedValueOnce(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
  expect((await route.GET(request())).status).toBe(401);
  for (const role of ["student", "professor"]) {
    profile.mockResolvedValueOnce({ id: staffId, role, lab_id: 7 });
    expect((await route.GET(request())).status).toBe(403);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("exports only the GET route handler", () => {
  expect(Object.keys(route)).toEqual(["GET"]);
});

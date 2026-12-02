import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifyInternalToken } from "@unitrack/internal-auth";
import { AuthorizationError } from "@/lib/auth/errors";
import { GET } from "@/app/api/reservations/route";
import { POST as cancel } from "@/app/api/reservations/[reservationId]/cancel/route";

const { profile } = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/authorization", () => ({ getAuthenticatedProfile: profile }));

const student = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const item = "33333333-3333-4333-8333-333333333333";
const secret = "public-dummy-test-secret-not-for-deployment";
const reservation = {
  id: "44444444-4444-4444-8444-444444444444", item_id: item, borrower_id: student, lab_id: 7,
  start_at: "2027-01-01T12:00:00Z", end_at: "2027-01-02T12:00:00Z", status: "fulfilled",
};
const request = () => new Request(`http://web.test/api/reservations?borrowerId=${other}&labId=99`, {
  headers: { Authorization: "Bearer browser-placeholder", "X-Borrower-Id": other, "X-Lab-Id": "99", "X-Role": "lab_assistant" },
});

beforeEach(() => {
  profile.mockReset();
  profile.mockResolvedValue({ id: student, role: "student", lab_id: 7 });
  vi.stubEnv("INTERNAL_JWT_SECRET", secret);
  vi.stubEnv("LOANS_SERVICE_URL", "http://loans.test");
  vi.stubEnv("EQUIPMENT_SERVICE_URL", "http://equipment.test");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("uses the verified profile and sends only display fields to the browser", async () => {
  const upstream = vi.fn(async (input: URL, init?: RequestInit) => {
    const token = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer /, "");
    expect(await verifyInternalToken(token, secret)).toMatchObject({ sub: student, role: "student", lab_id: 7 });
    expect(init?.cache).toBe("no-store");
    if (input.hostname === "loans.test") {
      expect(input.href).toBe("http://loans.test/reservations");
      return Response.json([{ ...reservation, handover_operation: { state: "completed" } }]);
    }
    expect(input.href).toBe(`http://equipment.test/items/batch?ids=${item}`);
    return Response.json([{ id: item, lab_id: 7, status: "available", name: "Camera" }]);
  });
  vi.stubGlobal("fetch", upstream);
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual([{
    id: reservation.id, item_id: item, start_at: reservation.start_at, end_at: reservation.end_at,
    status: "fulfilled", itemName: "Camera",
  }]);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it.each([{ borrower_id: other }, { lab_id: 99 }])("rejects out-of-scope Loans rows (%o)", async override => {
  const upstream = vi.fn(async () => Response.json([reservation, { ...reservation, ...override }]));
  vi.stubGlobal("fetch", upstream);
  const response = await GET(request());
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: "Invalid service response." });
  expect(upstream).toHaveBeenCalledOnce();
});

it("keeps the owned item identifier when Equipment cannot provide a same-lab label", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: URL) => Response.json(input.hostname === "loans.test"
    ? [reservation]
    : [{ id: item, lab_id: 99, status: "available", name: "Other lab label" }])));
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([expect.objectContaining({ item_id: item, itemName: null })]);
});

it("rejects an anonymous request before forwarding", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  profile.mockRejectedValue(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
  expect((await GET(request())).status).toBe(401);
  expect(upstream).not.toHaveBeenCalled();
});

it("rejects a Lab Assistant before forwarding", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  profile.mockResolvedValue({ id: other, role: "lab_assistant", lab_id: 7 });
  expect((await GET(request())).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

const cancelRequest = (origin = "http://web.test", reservationId = reservation.id) =>
  cancel(new Request("http://web.test/api/reservations/" + reservation.id + "/cancel", {
    method: "POST", headers: { Origin: origin }, body: JSON.stringify({ borrowerId: other, labId: 99 }),
  }), { params: Promise.resolve({ reservationId }) });

it("forwards cancellation with only the session identity and returns the approved receipt", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    const token = new Headers(init.headers).get("Authorization")?.replace(/^Bearer /, "");
    expect(await verifyInternalToken(token, secret)).toMatchObject({ sub: student, role: "student", lab_id: 7 });
    expect(url.pathname).toBe(`/reservations/${reservation.id}/cancel`);
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    return Response.json({ id: reservation.id, status: "cancelled", internal: "hidden" });
  }));
  const response = await cancelRequest();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id: reservation.id, status: "cancelled" });
});

it("rejects cross-origin writes, malformed IDs, staff and anonymous users before forwarding", async () => {
  const upstream = vi.fn();
  vi.stubGlobal("fetch", upstream);
  expect((await cancelRequest("http://other.test")).status).toBe(403);
  expect((await cancelRequest("http://web.test", "../pickup")).status).toBe(400);
  profile.mockResolvedValue({ id: other, role: "lab_assistant", lab_id: 7 });
  expect((await cancelRequest()).status).toBe(403);
  profile.mockRejectedValue(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
  expect((await cancelRequest()).status).toBe(401);
  expect(upstream).not.toHaveBeenCalled();
});

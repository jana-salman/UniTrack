import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthorizationError } from "@/lib/auth/errors";
import { GET } from "@/app/api/lab-dashboard/route";
import { callLoans, trustedIdentity } from "@/lib/gateway/loans";
import { callUsers } from "@/lib/gateway/users-client";
import { createServiceCaller } from "@/lib/gateway/call-service";
import type { DashboardData } from "@/lib/lab-dashboard";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/gateway/loans", () => ({ callLoans: vi.fn(), trustedIdentity: vi.fn() }));
vi.mock("@/lib/gateway/users-client", () => ({ callUsers: vi.fn() }));
vi.mock("@/lib/gateway/call-service", () => ({ createServiceCaller: vi.fn() }));

const id = (n: number) => `eece0430-0000-4000-8000-${String(n).padStart(12, "0")}`;
const assistant = { kind: "user", sub: id(1), role: "lab_assistant", lab_id: 7, rid: "dashboard-test" } as const;
const borrower = { id: id(2), full_name: "Maya Haddad", email: "private@example.test" };
const camera = { id: id(3), assetCode: "CAM-3", name: "Camera", category: "Video", status: "Borrowed", expectedReturn: null };
const tripod = { ...camera, id: id(4), assetCode: "TRI-4", name: "Tripod", status: "Inspection Required" };
const reservation = (n: number, start_at: string, end_at: string, status = "confirmed") => ({
  kind: "reservation", id: id(n), item_id: camera.id, borrower_id: borrower.id, lab_id: 7, start_at, end_at, status,
});
const loan = (n: number, due_date: string) => ({
  kind: "loan", id: id(n), item_id: camera.id, borrower_id: borrower.id, lab_id: 7, due_date,
});
const equipment = vi.fn();
const request = (query = "") => new Request("http://local.test/api/lab-dashboard" + query);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-07-10T21:15:00.000Z")); // July 11 at 00:15 in Beirut.
  vi.mocked(trustedIdentity).mockResolvedValue(assistant);
  vi.mocked(createServiceCaller).mockReturnValue(equipment);
  equipment.mockImplementation(async () => Response.json([camera, tripod]));
  vi.mocked(callUsers).mockImplementation(async () => Response.json([borrower]));
  vi.mocked(callLoans).mockImplementation(async () => Response.json([
    reservation(10, "2026-07-10T21:00:00Z", "2026-07-10T22:00:00Z"),
    reservation(11, "2026-07-10T20:59:59Z", "2026-07-10T22:00:00Z"),
    reservation(12, "2026-07-10T21:05:00Z", "2026-07-10T21:15:00Z"),
    reservation(13, "2026-07-10T22:00:00Z", "2026-07-11T01:00:00Z", "fulfilled"),
    loan(14, "2026-07-10T20:59:59Z"),
    loan(15, "2026-07-10T21:00:00Z"),
    loan(16, "2026-07-10T21:15:00Z"),
    loan(17, "2026-07-11T20:59:59Z"),
    loan(18, "2026-07-11T21:00:00Z"),
    { kind: "return", id: id(19), item_id: tripod.id, lab_id: 7 },
  ]));
});
afterEach(() => vi.useRealTimers());

it("classifies today's pickups, returns, overdue loans, inspections and custody using Beirut day boundaries", async () => {
  const response = await GET(request("?labId=99"));
  const data: DashboardData = await response.json();
  expect(response.status).toBe(200);
  expect(data.pickups.map(row => row.id)).toEqual([id(10)]);
  expect(data.expectedReturns.map(row => row.id)).toEqual([id(15), id(16), id(17)]);
  expect(data.overdue.map(row => row.id)).toEqual([id(14), id(15)]);
  expect(data.inspections).toEqual([expect.objectContaining({ id: tripod.id, returnRecordId: id(19) })]);
  expect(data.borrowed).toHaveLength(5);
  expect(data.borrowed[2]).toMatchObject({ borrower: borrower.full_name, dueAt: "2026-07-10T21:15:00Z" });
  expect(JSON.stringify(data)).not.toContain(borrower.email);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(callLoans).toHaveBeenCalledWith("/dashboard", assistant);
  expect(equipment).toHaveBeenCalledWith("/items", assistant);
});

it.each([
  [id(13), [id(13)], [], []],
  ["CAM-3", [id(10), id(11), id(12), id(13)], [camera.id], []],
  ["Haddad", [id(10), id(11), id(12), id(13)], [], [borrower.full_name]],
] as const)("searches authorized data for %s", async (query, reservationIds, itemIds, students) => {
  vi.mocked(callUsers).mockImplementation(async path =>
    Response.json(path.startsWith("/profiles/batch") || query === "Haddad" ? [borrower] : []));
  const data: DashboardData = await (await GET(request("?q=" + encodeURIComponent(query)))).json();
  expect(data.search?.reservations.map(row => row.id)).toEqual(reservationIds);
  expect(data.search?.items.map(row => row.id)).toEqual(itemIds);
  expect(data.search?.students).toEqual(students);
  expect(callLoans).toHaveBeenCalledWith("/dashboard?history=1", assistant);
});

it("denies anonymous users and all roles except lab assistants before querying services", async () => {
  vi.mocked(trustedIdentity).mockRejectedValueOnce(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
  expect((await GET(request())).status).toBe(401);
  for (const role of ["student", "professor", "lab_manager"] as const) {
    vi.mocked(trustedIdentity).mockResolvedValueOnce({ ...assistant, role });
    expect((await GET(request())).status).toBe(403);
  }
  expect(callLoans).not.toHaveBeenCalled();
  expect(callUsers).not.toHaveBeenCalled();
  expect(equipment).not.toHaveBeenCalled();
});

it("rejects a foreign-lab custody row before requesting borrower labels", async () => {
  vi.mocked(callLoans).mockResolvedValue(Response.json([{ ...loan(21, "2026-07-11T08:00:00Z"), lab_id: 9 }]));
  const response = await GET(request());
  expect(response.status).toBe(503);
  expect(callUsers).not.toHaveBeenCalled();
  expect(await response.text()).not.toContain(id(21));
});

it("sanitizes upstream errors and returns empty sections for an empty laboratory", async () => {
  vi.mocked(callLoans).mockImplementation(async () => Response.json([]));
  equipment.mockResolvedValueOnce(new Response("private DB error", { status: 500 }));
  const error = await GET(request());
  expect(error.status).toBe(503);
  expect(await error.text()).not.toContain("private DB error");
  equipment.mockResolvedValueOnce(Response.json([]));
  const empty = await GET(request());
  expect(await empty.json()).toEqual({
    pickups: [], expectedReturns: [], overdue: [], inspections: [], borrowed: [], search: null,
  });
});

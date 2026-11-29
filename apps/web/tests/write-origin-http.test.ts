import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthorizationError } from "@/lib/auth/errors";
import { forwardHandover } from "@/lib/gateway/handover";
import { forwardReservation, forwardReturn } from "@/lib/gateway/loans";

const { profile, upstream } = vi.hoisted(() => ({ profile: vi.fn(), upstream: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/authorization", () => ({ getAuthenticatedProfile: profile }));
vi.mock("@/lib/gateway/call-service", () => ({ createServiceCaller: () => upstream }));

const origin = "http://localhost:4300";
const id = "11111111-1111-4111-8111-111111111111";
const writes = [
  { name: "reservation", route: "/reservations", role: "student", forward: forwardReservation },
  { name: "handover", route: `/handover/${id}`, role: "lab_assistant", forward: (request: Request) => forwardHandover(request, id, "submit") },
  { name: "handover recovery", route: `/handover/${id}/recover`, role: "lab_assistant", forward: (request: Request) => forwardHandover(request, id, "recover") },
  { name: "return", route: `/returns/${id}`, role: "lab_assistant", forward: (request: Request) => forwardReturn(request, id) },
];

function write(route: string, suppliedOrigin: string | null, listener = "http://0.0.0.0:3000") {
  const headers = new Headers({
    "Content-Type": "application/json",
    "X-Forwarded-Host": "unrelated.example",
    "X-Forwarded-Proto": "https",
  });
  if (suppliedOrigin !== null) headers.set("Origin", suppliedOrigin);
  return new Request(`${listener}/api${route}`, { method: "POST", headers, body: "{}" });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("PUBLIC_WEB_ORIGIN", origin);
  upstream.mockImplementation(async () => Response.json({ error: "Loans response" }, { status: 409 }));
});
afterEach(() => vi.unstubAllEnvs());

describe.each(writes)("$name gateway origin", ({ route, role, forward }) => {
  beforeEach(() => {
    profile.mockResolvedValue({ id, role, lab_id: 7 });
  });

  it.each([origin, "HTTP://LOCALHOST:4300"])("forwards the configured public origin (%s)", async value => {
    expect((await forward(write(route, value))).status).toBe(409);
    expect(upstream).toHaveBeenCalledExactlyOnceWith(route, expect.objectContaining({ role, sub: id, lab_id: 7 }), { method: "POST", body: {} });
  });

  it.each([
    "https://unrelated.example", // Matches spoofed forwarding headers.
    "http://localhost:4301",
    "http://0.0.0.0:3000",
    "http://localhost:4300/path",
    "http://localhost:4300, https://unrelated.example",
    "http://user@localhost:4300",
    "null",
    "",
    null,
  ])("rejects an invalid or untrusted Origin (%s) before forwarding", async value => {
    const response = await forward(write(route, value));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "Request origin is not permitted." });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("keeps unauthenticated requests blocked even with the trusted origin", async () => {
    profile.mockRejectedValue(new AuthorizationError(401, "unauthenticated", "Sign in is required."));
    expect((await forward(write(route, origin))).status).toBe(401);
    expect(upstream).not.toHaveBeenCalled();
  });
});

it.each(["", "http://localhost:4300/path", "*"])("fails closed for an invalid configured origin (%s)", async value => {
  vi.stubEnv("PUBLIC_WEB_ORIGIN", value);
  profile.mockResolvedValue({ id, role: "student", lab_id: 7 });
  expect((await forwardReservation(write("/reservations", origin, origin))).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

it("uses the request URL origin when PUBLIC_WEB_ORIGIN is unset", async () => {
  vi.stubEnv("PUBLIC_WEB_ORIGIN", undefined);
  profile.mockResolvedValue({ id, role: "student", lab_id: 7 });
  const direct = "https://web.example";
  expect((await forwardReservation(write("/reservations", "https://web.example:443", direct))).status).toBe(409);
  expect((await forwardReservation(write("/reservations", origin, direct))).status).toBe(403);
  expect(upstream).toHaveBeenCalledOnce();
});

it("does not let a Lab Assistant create a Student reservation", async () => {
  profile.mockResolvedValue({ id, role: "lab_assistant", lab_id: 7 });
  expect((await forwardReservation(write("/reservations", origin))).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});

import { expect, it, vi } from "vitest";
import { GET } from "../app/inspections/route";
import { LoansError } from "../lib/errors";

const { authorize, query, candidates } = vi.hoisted(() => ({
  authorize: vi.fn(), query: vi.fn(), candidates: vi.fn(),
}));
vi.mock("../lib/authorization", () => ({ requireUser: authorize }));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));
vi.mock("../lib/equipment-http", () => ({ getInspectionCandidates: candidates }));

const request = new Request("http://loans/inspections");

it("scopes both service reads to the verified lab and filters stale inspection owners", async () => {
  const actor = { role: "lab_assistant", lab_id: 7 };
  authorize.mockResolvedValue(actor);
  query.mockResolvedValue({ rows: [
    { loanId: "old", itemId: "item", owner: "old-owner" },
    { loanId: "current", itemId: "item", owner: "current-owner" },
    { loanId: "missing", itemId: "different", owner: "missing-owner" },
  ] });
  candidates.mockResolvedValue([{ id: "item", name: "Camera", owner: "current-owner" }]);
  const response = await GET(request);
  expect(authorize).toHaveBeenCalledWith(request, ["lab_assistant"]);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("WHERE l.lab_id = $1"), [7]);
  expect(candidates).toHaveBeenCalledWith(actor, ["item", "different"]);
  expect(await response.json()).toEqual([{ loanId: "current", name: "Camera" }]);
});

it("rejects unauthorized callers before querying either service", async () => {
  query.mockClear();
  candidates.mockClear();
  authorize.mockRejectedValueOnce(new LoansError(403, "forbidden", "Permission denied."));
  expect((await GET(request)).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
  expect(candidates).not.toHaveBeenCalled();
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserIdentity } from "@unitrack/contracts";
import type { ReturnEquipmentPort } from "../lib/returns/equipment-port";
import { resolveInspection } from "../lib/returns/resolve-inspection";
import { getReturnDetails, hasActivePickup } from "../lib/returns/queries";
import { getReturnHistory } from "../lib/returns/history";
import { LoansError } from "../lib/errors";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query: vi.fn(async () => ({ rows: [] })), connect: async () => ({ query, release: vi.fn() }) }) }));
vi.mock("../lib/returns/queries", () => ({ getReturnDetails: vi.fn(), hasActivePickup: vi.fn() }));
vi.mock("../lib/returns/history", () => ({ getReturnHistory: vi.fn() }));

const loanId = "11111111-1111-4111-8111-111111111111";
const componentId = "22222222-2222-4222-8222-222222222222";
const actor: UserIdentity = { kind: "user", sub: "assistant", role: "lab_assistant", lab_id: 1, rid: "request" };
const now = new Date();
const owner = "return:original:0:apply";
const item = { id: "item", name: "Kit", labId: 1, status: "inspection_required" as const };
const changeStatus = vi.fn<ReturnEquipmentPort["changeStatus"]>();
const getItem = vi.fn<ReturnEquipmentPort["getItem"]>();
const port: ReturnEquipmentPort = { getItem, changeStatus, getComponents: vi.fn() };
const condition = { id: "record", kitComponentId: componentId, conditionStatus: "good" as const, notes: null, recordedAt: now.toISOString() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getReturnDetails).mockResolvedValue({
    loan: { id: loanId, item_id: item.id, borrower_id: "borrower", reservation_id: null, lab_id: 1, borrowed_at: now, due_date: now, returned_at: now },
    pickupConditions: [],
  });
  vi.mocked(getReturnHistory).mockResolvedValue({ conditions: [condition], returnedAt: now.toISOString(), isLate: false });
  vi.mocked(hasActivePickup).mockResolvedValue(false);
  query.mockImplementation(async (sql: string) => sql.startsWith("select case") ? { rows: [{ owner, active: false }] } : { rows: sql.includes("reservation_resources") ? [{ active: false }] : [] });
  getItem.mockResolvedValue(item);
  changeStatus.mockResolvedValue({ changed: true });
});

function resolve(outcome: string, recovered: string[] = []) {
  return resolveInspection(loanId, actor, port, { outcome, recovered, note: "Checked on bench" });
}

describe("return inspection", () => {
  it.each([["clear", "available"], ["repair", "under_maintenance"], ["lost", "lost"]])("records %s as %s under the return owner", async (outcome, status) => {
    await expect(resolve(outcome)).resolves.toEqual({ status });
    expect(changeStatus).toHaveBeenCalledWith(expect.objectContaining({
      status, labId: 1, changedBy: actor.sub, expectedStatus: ["inspection_required"],
      expectedOperationKey: owner, reason: expect.stringContaining("Checked on bench"),
    }));
  });

  it("keeps missing components unavailable until all are accounted for", async () => {
    vi.mocked(getReturnHistory).mockResolvedValue({ conditions: [{ ...condition, conditionStatus: "missing" }], returnedAt: now.toISOString(), isLate: false });
    await expect(resolve("clear")).rejects.toMatchObject({ status: 409 });
    await expect(resolve("missing")).resolves.toEqual({ status: "inspection_required" });
    changeStatus.mockRejectedValueOnce(new LoansError(409, "equipment_rejected", "Ownership changed"));
    await expect(resolve("clear", [componentId])).resolves.toEqual({ status: "available" });
    expect(changeStatus).toHaveBeenLastCalledWith(expect.objectContaining({
      expectedOperationKey: "inspection:" + loanId + ":missing",
      reason: expect.stringContaining(componentId),
    }));
  });

  it("blocks invalid decisions, out-of-lab loans and ineligible equipment", async () => {
    await expect(resolve("reserved")).rejects.toMatchObject({ status: 400 });
    vi.mocked(getReturnDetails).mockResolvedValueOnce(null);
    await expect(resolve("clear")).rejects.toMatchObject({ status: 404 });
    expect(getReturnDetails).toHaveBeenCalledWith(loanId, actor.lab_id);
    getItem.mockResolvedValueOnce({ ...item, status: "available" });
    await expect(resolve("clear")).rejects.toMatchObject({ status: 409 });
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it("preserves active custody and pickup windows", async () => {
    query.mockImplementationOnce(async () => ({ rows: [] }));
    query.mockImplementationOnce(async () => ({ rows: [] }));
    query.mockResolvedValueOnce({ rows: [{ owner, active: true }] });
    await expect(resolve("repair")).rejects.toMatchObject({ status: 409 });
    vi.mocked(hasActivePickup).mockResolvedValueOnce(true);
    await expect(resolve("clear")).rejects.toMatchObject({ status: 409 });
    expect(changeStatus).not.toHaveBeenCalled();
  });

  it("checks tracked-kit pickup resources under the shared custody lock", async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("reservation_resources")) return { rows: [{ active: true }] };
      return { rows: [{ owner, active: false }] };
    });
    await expect(resolve("clear")).rejects.toMatchObject({ status: 409 });
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements.findIndex(sql => sql.includes("pg_advisory_xact_lock")))
      .toBeLessThan(statements.findIndex(sql => sql.includes("reservation_resources")));
    expect(changeStatus).not.toHaveBeenCalled();
  });
});

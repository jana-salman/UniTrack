import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isEquipmentHistoryLabels, type ProfileRole } from "@unitrack/contracts";
import { signInternalToken } from "@unitrack/internal-auth";
import { GET } from "../app/items/batch/route";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

const testSecret = "synthetic-equipment-history-test";
const kit = "00000000-0000-4000-8000-000000000001";
const otherItem = "00000000-0000-4000-8000-000000000002";
const component = "00000000-0000-4000-8000-000000000003";
const item = { id: kit, name: "Field kit", asset_code: "KIT-7", lab_id: 7, condition: "good", status: "available" };

async function request(role: ProfileRole, include = true) {
  const token = await signInternalToken({ kind: "user", sub: kit, role, lab_id: 7, rid: "kit-labels" }, testSecret);
  const url = `http://equipment.test/items/batch?ids=${kit},${otherItem},${kit}&labId=99`;
  return new Request(url + (include ? "&include=history-labels" : ""), { headers: { Authorization: "Bearer " + token } });
}

beforeEach(() => {
  query.mockReset();
  vi.stubEnv("INTERNAL_JWT_SECRET", testSecret);
});
afterEach(() => vi.unstubAllEnvs());

it.each(["lab_assistant", "lab_manager"] as const)("batches historical labels for %s using the signed lab", async role => {
  query.mockResolvedValueOnce({ rows: [item] }).mockResolvedValueOnce({
    rows: [{ kit_item_id: kit, id: component, component_name: "Legacy power lead" }],
  });
  const response = await GET(await request(role));
  const data = await response.json();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(data.every(isEquipmentHistoryLabels)).toBe(true);
  expect(data).toEqual([{
    id: kit, name: "Field kit", asset_code: "KIT-7", lab_id: 7,
    components: [{ id: component, component_name: "Legacy power lead" }],
  }]);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining("AND lab_id = $2"), [[kit, otherItem], 7]);
  expect(query).toHaveBeenNthCalledWith(2, expect.stringContaining("c.lab_id = $2"), [[kit], 7]);
  expect(query.mock.calls[1][0]).not.toContain("is_active");
});

it.each(["student", "professor"] as const)("denies expanded labels to %s before querying", async role => {
  expect((await GET(await request(role))).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("keeps the original batch response and student access unchanged", async () => {
  query.mockResolvedValue({ rows: [item] });
  expect(await (await GET(await request("student", false))).json()).toEqual([item]);
  expect(query).toHaveBeenCalledTimes(1);
});

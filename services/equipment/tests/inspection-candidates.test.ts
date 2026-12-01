import { expect, it, vi } from "vitest";
import { GET } from "../app/items/inspection-candidates/route";

const { authorize, query } = vi.hoisted(() => ({ authorize: vi.fn(), query: vi.fn() }));
vi.mock("../lib/auth/authorization", () => ({ requireRole: authorize }));
vi.mock("../lib/db", () => ({ getDatabasePool: () => ({ query }) }));

it("uses the authenticated lab and filters for Inspection Required items", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const request = new Request("http://equipment/items/inspection-candidates?lab=99&id=" + id);
  authorize.mockResolvedValue({ lab_id: 7 });
  query.mockResolvedValue({ rows: [] });
  const response = await GET(request);
  expect(authorize).toHaveBeenCalledWith(request, ["lab_assistant"]);
  expect(query).toHaveBeenCalledWith(expect.stringMatching(/lab_id = \$1.*status = 'inspection_required'/), [7, [id]]);
  expect(await response.json()).toEqual([]);
});

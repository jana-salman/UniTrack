import { requireRole } from "../../../lib/auth/authorization";
import { getDatabasePool } from "../../../lib/db";
import { lookupError } from "../../../lib/http";
import { ITEM_ID } from "../../../lib/item-lookups";

export async function GET(request: Request) {
  try {
    const actor = await requireRole(request, ["lab_assistant"]);
    const ids = new URL(request.url).searchParams.getAll("id");
    if (!ids.length || ids.length > 100 || ids.some(id => !ITEM_ID.test(id))) {
      return Response.json({ error: "Invalid equipment IDs." }, { status: 400 });
    }
    const { rows } = await getDatabasePool().query(
      "select id, name, status_request_key as owner from public.equipment_items where lab_id = $1 and id = any($2::uuid[]) and status = 'inspection_required'",
      [actor.lab_id, ids],
    );
    return Response.json(rows, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return lookupError(error); }
}

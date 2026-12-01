import { requireUser } from "../../lib/authorization";
import { loansFailure } from "../../lib/errors";
import { getDatabasePool } from "../../lib/db";
import { getInspectionCandidates } from "../../lib/equipment-http";

export async function GET(request: Request) {
  try {
    const actor = await requireUser(request, ["lab_assistant"]);
    const { rows } = await getDatabasePool().query<{
      loanId: string; itemId: string; owner: string; discoveryRecorded: boolean;
    }>(
      `SELECT l.id AS "loanId", l.item_id AS "itemId",
             (l.return_operation->>'key') || ':' || (l.return_operation->>'attempt') || ':apply' AS owner,
             EXISTS (
               SELECT 1 FROM public.condition_records c
               WHERE c.loan_id = l.id AND c.item_id = l.item_id AND c.lab_id = l.lab_id
                 AND c.phase = 'inspection' AND c.condition_status = 'missing'
             ) AS "discoveryRecorded"
      FROM public.loans l
      WHERE l.lab_id = $1 AND l.returned_at IS NOT NULL
        AND l.return_operation->>'state' = 'completed'
        AND l.return_operation #>> '{result,status}' = 'inspection_required'
        AND EXISTS (
          SELECT 1 FROM public.condition_records c
          WHERE c.loan_id = l.id AND c.item_id = l.item_id AND c.lab_id = l.lab_id AND c.phase = 'return'
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.loans active
          WHERE active.item_id = l.item_id AND active.lab_id = l.lab_id AND active.returned_at IS NULL
        )
      ORDER BY l.returned_at DESC, l.id`,
      [actor.lab_id],
    );
    const ids = [...new Set(rows.map(row => row.itemId))];
    const items = new Map<string, Awaited<ReturnType<typeof getInspectionCandidates>>[number]>();
    for (let start = 0; start < ids.length; start += 100) {
      for (const item of await getInspectionCandidates(actor, ids.slice(start, start + 100))) items.set(item.id, item);
    }
    const pending = rows.flatMap(row => {
      const item = items.get(row.itemId);
      const prefix = "inspection:" + row.loanId;
      if (!item || (item.owner !== row.owner && item.owner !== prefix + ":missing" &&
        !(row.discoveryRecorded && item.owner === prefix + ":discovered"))) return [];
      return [{ loanId: row.loanId, name: item.name }];
    });
    return Response.json(pending, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return loansFailure(error); }
}

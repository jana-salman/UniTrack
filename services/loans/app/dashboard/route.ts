import { requireUser } from "../../lib/authorization";
import { getDatabasePool } from "../../lib/db";
import { loansFailure } from "../../lib/errors";

export async function GET(request: Request) {
  try {
    const actor = await requireUser(request, ["lab_assistant"]);
    const includeHistory = new URL(request.url).searchParams.get("history") === "1";
    const { rows } = await getDatabasePool().query(
      `WITH latest_returns AS (
         SELECT DISTINCT ON (item_id) id, item_id, lab_id
           FROM public.loans
          WHERE lab_id = $1 AND returned_at IS NOT NULL
          ORDER BY item_id, returned_at DESC, id
       )
       SELECT 'reservation' AS kind, id, item_id, borrower_id, lab_id,
              start_at, end_at, status::text, NULL::timestamptz AS due_date
         FROM public.reservations
        WHERE lab_id = $1 AND ($2 OR status = 'confirmed')
        UNION ALL
       SELECT 'loan' AS kind, id, item_id, borrower_id, lab_id,
              NULL, NULL, NULL, due_date
         FROM public.loans
        WHERE lab_id = $1 AND returned_at IS NULL
        UNION ALL
       SELECT 'return' AS kind, r.id, r.item_id, NULL, r.lab_id,
              NULL, NULL, NULL, NULL
         FROM latest_returns r
        WHERE EXISTS (
          SELECT 1 FROM public.condition_records c
           WHERE c.loan_id = r.id AND c.item_id = r.item_id AND c.lab_id = r.lab_id AND c.phase = 'return'
        )
        ORDER BY start_at, due_date, id`,
      [actor.lab_id, includeHistory],
    );
    return Response.json(rows, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": actor.rid } });
  } catch (error) {
    return loansFailure(error);
  }
}

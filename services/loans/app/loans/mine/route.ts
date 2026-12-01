import { requireUser } from "../../../lib/authorization";
import { loansFailure } from "../../../lib/errors";
import { getOwnLoans } from "../../../lib/loans/read";

export async function GET(request: Request) {
  try {
    const actor = await requireUser(request, ["student"]);
    const loans = await getOwnLoans(actor.sub, actor.lab_id);
    return Response.json(loans, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": actor.rid } });
  } catch (error) {
    return loansFailure(error);
  }
}

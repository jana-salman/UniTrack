import { BORROWING_HISTORY_ROLES } from "@unitrack/contracts";
import { requireUser } from "../../../lib/authorization";
import { loansFailure } from "../../../lib/errors";
import { getLabBorrowingHistory } from "../../../lib/loans/read";

export async function GET(request: Request) {
  try {
    const actor = await requireUser(request, BORROWING_HISTORY_ROLES);
    const history = await getLabBorrowingHistory(actor.lab_id);
    return Response.json(history, { headers: { "Cache-Control": "private, no-store", "X-Request-Id": actor.rid } });
  } catch (error) {
    return loansFailure(error);
  }
}

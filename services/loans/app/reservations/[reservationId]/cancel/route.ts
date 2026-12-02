import { requireUser } from "../../../../lib/authorization";
import { loansFailure } from "../../../../lib/errors";
import { cancelReservation } from "../../../../lib/reservations/cancel";

type Context = { params: Promise<{ reservationId: string }> };

export async function POST(request: Request, context: Context) {
  try {
    const actor = await requireUser(request, ["student"]);
    const { reservationId } = await context.params;
    const result = await cancelReservation(reservationId, actor);
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store", "X-Request-Id": actor.rid },
    });
  } catch (error) {
    return loansFailure(error);
  }
}

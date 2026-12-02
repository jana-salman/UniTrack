import { forwardReservationCancellation } from "@/lib/gateway/reservations";

type Context = { params: Promise<{ reservationId: string }> };

export async function POST(request: Request, context: Context) {
  return forwardReservationCancellation(request, (await context.params).reservationId);
}

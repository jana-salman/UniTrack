import { forwardReservation } from "@/lib/gateway/loans";
import { forwardOwnReservations } from "@/lib/gateway/reservations";

export function GET(request: Request) {
  return forwardOwnReservations(request);
}

export function POST(request: Request) {
  return forwardReservation(request);
}

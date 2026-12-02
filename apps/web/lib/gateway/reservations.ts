import "server-only";
import { isProfileId, isReservationCancellation, isReservationRecord, type StudentReservation } from "@unitrack/contracts";
import { AuthorizationError } from "@/lib/auth/errors";
import { equipmentNames } from "./equipment-names";
import { callLoans, trustedIdentity } from "./loans";
import { isTrustedWriteOrigin } from "./write-origin";

export async function forwardReservationCancellation(request: Request, reservationId: string): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    const identity = await trustedIdentity(request);
    headers.set("X-Request-Id", identity.rid);
    if (identity.role !== "student") return Response.json({ error: "Permission denied." }, { status: 403, headers });
    if (!isTrustedWriteOrigin(request)) return Response.json({ error: "Request origin is not permitted." }, { status: 403, headers });
    if (!isProfileId(reservationId)) return Response.json({ error: "Invalid reservation ID." }, { status: 400, headers });

    const id = reservationId.toLowerCase();
    const response = await callLoans(`/reservations/${id}/cancel`, identity, { method: "POST", body: undefined });
    if (!response.ok) {
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const result: unknown = await response.json();
    if (!isReservationCancellation(result) || result.id !== id) {
      return Response.json({ error: "Invalid service response." }, { status: 502, headers });
    }
    return Response.json({ id, status: result.status }, { headers });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    return Response.json({ error: "Reservation cancellation is temporarily unavailable." }, { status: 503, headers });
  }
}

export async function forwardOwnReservations(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    const identity = await trustedIdentity(request);
    headers.set("X-Request-Id", identity.rid);
    if (identity.role !== "student") return Response.json({ error: "Permission denied." }, { status: 403, headers });

    const response = await callLoans("/reservations", identity);
    if (!response.ok) {
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || !rows.every(isReservationRecord) || rows.some(row => row.borrower_id !== identity.sub || row.lab_id !== identity.lab_id)) {
      return Response.json({ error: "Invalid service response." }, { status: 502, headers });
    }
    const names = await equipmentNames([...new Set(rows.map(row => row.item_id))], identity);
    const reservations: StudentReservation[] = rows.map(({ id, item_id, start_at, end_at, status, canCancel }) => ({
      id, item_id, start_at, end_at, status, itemName: names.get(item_id) ?? null,
      ...(canCancel === undefined ? {} : { canCancel }),
    }));
    return Response.json(reservations, { headers });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    return Response.json({ error: "Reservations are temporarily unavailable." }, { status: 503, headers });
  }
}

import "server-only";
import { isProfileId, type UserIdentity } from "@unitrack/contracts";
import { getDatabasePool } from "../db";
import { LoansError } from "../errors";

function missing(): never {
  throw new LoansError(404, "reservation_not_found", "Reservation not found.");
}

export async function cancelReservation(reservationId: string, actor: UserIdentity) {
  if (actor.kind !== "user" || actor.role !== "student") throw new LoansError(403, "forbidden", "Permission denied.");
  if (!isProfileId(reservationId)) throw new LoansError(400, "invalid_reservation", "Invalid reservation ID.");

  const scope = [reservationId, actor.sub, actor.lab_id];
  const client = await getDatabasePool().connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const lookup = await client.query<{ item_id: string }>(
      "select item_id from public.reservations where id = $1 and borrower_id = $2 and lab_id = $3", scope);
    const itemId = lookup.rows[0]?.item_id ?? missing();
    // Match booking and handover's item-first lock order before checking mutable state.
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["loans:item:" + itemId]);
    const locked = await client.query<{ id: string; status: string; handover_clear: boolean }>(
      `select id, status, (handover_operation is null or handover_operation ->> 'state' = 'compensated') as handover_clear
         from public.reservations where id = $1 and borrower_id = $2 and lab_id = $3 and item_id = $4 for update`,
      [...scope, itemId]);
    const reservation = locked.rows[0] ?? missing();
    if (reservation.status !== "cancelled") {
      if (reservation.status !== "confirmed" || !reservation.handover_clear) {
        throw new LoansError(409, "reservation_not_cancellable", "Only confirmed reservations awaiting pickup can be cancelled.");
      }
      const loan = await client.query("select 1 from public.loans where reservation_id = $1 limit 1", [reservation.id]);
      if (loan.rows.length) throw new LoansError(409, "reservation_not_cancellable", "Only confirmed reservations awaiting pickup can be cancelled.");
      // S2-05 mirrors the status to all reserved resources in this transaction.
      await client.query("update public.reservations set status = 'cancelled' where id = $1", [reservation.id]);
    }
    await client.query("COMMIT");
    return { id: reservation.id, status: "cancelled" as const };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

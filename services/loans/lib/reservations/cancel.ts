import "server-only";
import { randomUUID } from "node:crypto";
import { isProfileId, reservationReleaseLeaseKey, type UserIdentity } from "@unitrack/contracts";
import type { PoolClient } from "pg";
import { getDatabasePool } from "../db";
import { releaseReservedEquipment } from "../equipment-http";
import { LoansError } from "../errors";

function missing(): never {
  throw new LoansError(404, "reservation_not_found", "Reservation not found.");
}

const lockItem = (client: PoolClient, itemId: string) =>
  client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["loans:item:" + itemId]);

async function releasePickupHold(client: PoolClient, itemId: string, id: string, actor: UserIdentity) {
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await lockItem(client, itemId);
  const { rows } = await client.query<{ releasable: boolean }>(
    `select not exists (
       select 1 from public.reservation_resources where resource_item_id = $1 and lab_id = $2
         and status = 'confirmed' and start_at <= statement_timestamp() and end_at > statement_timestamp()
     ) and not exists (
       select 1 from public.loans where item_id = $1 and lab_id = $2 and returned_at is null
     ) as releasable`, [itemId, actor.lab_id]);
  if (rows[0]?.releasable) {
    const lease = randomUUID();
    const key = reservationReleaseLeaseKey(lease);
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
    try {
      await releaseReservedEquipment(itemId, id, actor, lease);
    } finally {
      // If HTTP times out after Equipment validated the lease, wait for its
      // transaction before unlocking the item. Late callers fail the lease check.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key + ":equipment"]);
    }
  }
  await client.query("COMMIT");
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
    await lockItem(client, itemId);
    const locked = await client.query<{ id: string; status: string; handover_clear: boolean; active_window: boolean }>(
      `select id, status, (handover_operation is null or handover_operation ->> 'state' = 'compensated') as handover_clear,
              (start_at <= statement_timestamp() and end_at > statement_timestamp()) as active_window
         from public.reservations where id = $1 and borrower_id = $2 and lab_id = $3 and item_id = $4 for update`,
      [...scope, itemId]);
    const reservation = locked.rows[0] ?? missing();
    if (reservation.status !== "cancelled") {
      if (reservation.status !== "confirmed" || !reservation.handover_clear) {
        throw new LoansError(409, "reservation_not_cancellable", "Only confirmed reservations awaiting pickup can be cancelled.");
      }
      const loan = await client.query("select 1 from public.loans where reservation_id = $1 limit 1", [reservation.id]);
      if (loan.rows.length) throw new LoansError(409, "reservation_not_cancellable", "Only confirmed reservations awaiting pickup can be cancelled.");
      if (reservation.active_window) {
        const returning = await client.query(
          `select 1 from public.loans where item_id = $1 and lab_id = $2 and returned_at is null
             and return_operation #>> '{result,status}' = 'reserved' limit 1`, [itemId, actor.lab_id]);
        if (returning.rows.length) throw new LoansError(409, "reservation_return_in_progress", "Equipment is being returned. Try cancelling again after the return finishes.");
      }
      // S2-05 mirrors the status to all reserved resources in this transaction.
      await client.query("update public.reservations set status = 'cancelled' where id = $1", [reservation.id]);
    }
    await client.query("COMMIT");
    // Only an active pickup window can account for a physical Reserved hold.
    // Persist cancellation first so releasing the hold never precedes cancellation.
    if (reservation.active_window) {
      try {
        await releasePickupHold(client, itemId, reservation.id, actor);
      } catch {
        throw new LoansError(503, "reservation_release_pending", "Reservation was cancelled. Retry to finish updating equipment availability.");
      }
    }
    return { id: reservation.id, status: "cancelled" as const };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

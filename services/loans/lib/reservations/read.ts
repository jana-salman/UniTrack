import "server-only";
import type { ReservationRecord } from "@unitrack/contracts";
import { getDatabasePool } from "../db";

type Row = Omit<ReservationRecord, "start_at" | "end_at"> & { start_at: Date; end_at: Date; blocked?: boolean };

export async function getOwnReservations(borrowerId: string, labId: number): Promise<ReservationRecord[]> {
  // The read still works on databases awaiting the handover column migration.
  const { rows } = await getDatabasePool().query<Row>(
    `SELECT id, item_id, borrower_id, lab_id, start_at, end_at, status,
            status = 'confirmed' AND (
              (NULLIF(to_jsonb(r) -> 'handover_operation', 'null'::jsonb) IS NOT NULL
                AND to_jsonb(r) #>> '{handover_operation,state}' IS DISTINCT FROM 'compensated')
              OR EXISTS (SELECT 1 FROM public.loans WHERE reservation_id = r.id)
            ) AS blocked
       FROM public.reservations r
      WHERE borrower_id = $1 AND lab_id = $2
      ORDER BY start_at DESC, id`,
    [borrowerId, labId],
  );
  return rows.map(({ blocked, ...row }) => ({
    ...row, start_at: row.start_at.toISOString(), end_at: row.end_at.toISOString(),
    ...(blocked ? { canCancel: false } : {}),
  }));
}

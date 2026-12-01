import "server-only";
import type { ReservationRecord } from "@unitrack/contracts";
import { getDatabasePool } from "../db";

type Row = Omit<ReservationRecord, "start_at" | "end_at"> & { start_at: Date; end_at: Date };

export async function getOwnReservations(borrowerId: string, labId: number): Promise<ReservationRecord[]> {
  const { rows } = await getDatabasePool().query<Row>(
    `SELECT id, item_id, borrower_id, lab_id, start_at, end_at, status
       FROM public.reservations
      WHERE borrower_id = $1 AND lab_id = $2
      ORDER BY start_at DESC, id`,
    [borrowerId, labId],
  );
  return rows.map(row => ({ ...row, start_at: row.start_at.toISOString(), end_at: row.end_at.toISOString() }));
}

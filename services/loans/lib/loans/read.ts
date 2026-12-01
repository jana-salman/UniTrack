import "server-only";
import type { OwnLoanRecord, StudentLoanStatus } from "@unitrack/contracts";
import { getDatabasePool } from "../db";
import { isPastDue } from "./due-time";

type Row = Omit<OwnLoanRecord, "borrowed_at" | "due_date" | "returned_at" | "status"> & {
  borrowed_at: Date;
  due_date: Date;
  returned_at: Date | null;
};

function loanStatus(dueDate: Date, returnedAt: Date | null, now: number): StudentLoanStatus {
  if (returnedAt) return isPastDue(dueDate.getTime(), returnedAt.getTime()) ? "returned_late" : "returned";
  return isPastDue(dueDate.getTime(), now) ? "overdue" : "active";
}

export async function getOwnLoans(borrowerId: string, labId: number): Promise<OwnLoanRecord[]> {
  const { rows } = await getDatabasePool().query<Row>(
    `SELECT id, item_id, borrower_id, lab_id, borrowed_at, due_date, returned_at
       FROM public.loans
      WHERE borrower_id = $1 AND lab_id = $2
      ORDER BY returned_at IS NOT NULL, COALESCE(returned_at, borrowed_at) DESC, id`,
    [borrowerId, labId],
  );
  const now = Date.now();
  return rows.map(row => ({
    ...row,
    borrowed_at: row.borrowed_at.toISOString(),
    due_date: row.due_date.toISOString(),
    returned_at: row.returned_at?.toISOString() ?? null,
    status: loanStatus(row.due_date, row.returned_at, now),
  }));
}

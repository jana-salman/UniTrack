import "server-only";
import type { BorrowingHistoryRecord, ConditionStatus, OwnLoanRecord, StudentLoanStatus } from "@unitrack/contracts";
import { getDatabasePool } from "../db";
import { isPastDue } from "./due-time";

type LoanRow = Omit<OwnLoanRecord, "borrowed_at" | "due_date" | "returned_at" | "status"> & {
  borrowed_at: Date;
  due_date: Date;
  returned_at: Date | null;
};

type HistoryRow = LoanRow & ({
  condition_id: string;
  kit_component_id: string | null;
  phase: "pickup" | "return";
  condition_status: ConditionStatus;
  notes: string | null;
  recorded_at: Date;
} | { condition_id: null });

function loanStatus(dueDate: Date, returnedAt: Date | null, now: number): StudentLoanStatus {
  if (returnedAt) return isPastDue(dueDate.getTime(), returnedAt.getTime()) ? "returned_late" : "returned";
  return isPastDue(dueDate.getTime(), now) ? "overdue" : "active";
}

function toLoanRecord(row: LoanRow, now: number): OwnLoanRecord {
  return {
    id: row.id, item_id: row.item_id, borrower_id: row.borrower_id, lab_id: row.lab_id,
    borrowed_at: row.borrowed_at.toISOString(),
    due_date: row.due_date.toISOString(),
    returned_at: row.returned_at?.toISOString() ?? null,
    status: loanStatus(row.due_date, row.returned_at, now),
  };
}

export async function getOwnLoans(borrowerId: string, labId: number): Promise<OwnLoanRecord[]> {
  const { rows } = await getDatabasePool().query<LoanRow>(
    `SELECT id, item_id, borrower_id, lab_id, borrowed_at, due_date, returned_at
       FROM public.loans
      WHERE borrower_id = $1 AND lab_id = $2
      ORDER BY returned_at IS NOT NULL, COALESCE(returned_at, borrowed_at) DESC, id`,
    [borrowerId, labId],
  );
  const now = Date.now();
  return rows.map(row => toLoanRecord(row, now));
}

export async function getLabBorrowingHistory(labId: number): Promise<BorrowingHistoryRecord[]> {
  const { rows } = await getDatabasePool().query<HistoryRow>(
    `SELECT l.id, l.item_id, l.borrower_id, l.lab_id, l.borrowed_at, l.due_date, l.returned_at,
            c.id AS condition_id, c.kit_component_id, c.phase, c.condition_status, c.notes, c.recorded_at
       FROM public.loans l
       LEFT JOIN public.condition_records c
         ON c.loan_id = l.id AND c.item_id = l.item_id AND c.lab_id = l.lab_id
         AND (c.phase = 'pickup' OR (c.phase = 'return' AND l.returned_at IS NOT NULL))
      WHERE l.lab_id = $1
      ORDER BY l.borrowed_at DESC, l.id, c.recorded_at, c.id`,
    [labId],
  );
  const now = Date.now();
  const history = new Map<string, BorrowingHistoryRecord>();
  for (const row of rows) {
    let loan = history.get(row.id);
    if (!loan) {
      loan = { ...toLoanRecord(row, now), pickupConditions: [], returnConditions: [] };
      history.set(row.id, loan);
    }
    if (row.condition_id === null) continue;
    const conditions = row.phase === "pickup" ? loan.pickupConditions : loan.returnConditions;
    conditions.push({
      id: row.condition_id, kitComponentId: row.kit_component_id, conditionStatus: row.condition_status,
      notes: row.notes, recordedAt: row.recorded_at.toISOString(),
    });
  }
  return [...history.values()];
}

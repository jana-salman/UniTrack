import { isOwnLoanRecord, isStudentLoan, type OwnLoanRecord, type StudentLoan } from "./loans.js";
import { isRecordedReturnCondition, type RecordedReturnCondition } from "./returns.js";

export const BORROWING_HISTORY_ROLES = ["lab_assistant", "lab_manager"] as const;

export function isBorrowingHistoryRole(role: unknown): role is (typeof BORROWING_HISTORY_ROLES)[number] {
  return BORROWING_HISTORY_ROLES.some(allowed => role === allowed);
}

export interface BorrowingHistoryRecord extends OwnLoanRecord {
  pickupConditions: RecordedReturnCondition[];
  returnConditions: RecordedReturnCondition[];
}

export interface HistoryCondition extends RecordedReturnCondition {
  componentName: string | null;
}

export interface BorrowingHistoryEntry extends StudentLoan {
  assetCode: string | null;
  borrowerName: string | null;
  pickupConditions: HistoryCondition[];
  returnConditions: HistoryCondition[];
}

export function isBorrowingHistoryRecord(value: unknown): value is BorrowingHistoryRecord {
  if (!isOwnLoanRecord(value)) return false;
  const { pickupConditions, returnConditions } = value as Partial<BorrowingHistoryRecord>;
  return Array.isArray(pickupConditions) && pickupConditions.every(isRecordedReturnCondition)
    && Array.isArray(returnConditions) && returnConditions.every(isRecordedReturnCondition)
    && (value.returned_at !== null || returnConditions.length === 0);
}

function isHistoryCondition(value: unknown): value is HistoryCondition {
  return isRecordedReturnCondition(value) && isNullableText((value as HistoryCondition).componentName);
}

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

export function isBorrowingHistoryEntry(value: unknown): value is BorrowingHistoryEntry {
  if (!isStudentLoan(value)) return false;
  const { assetCode, borrowerName, pickupConditions, returnConditions } = value as Partial<BorrowingHistoryEntry>;
  return isNullableText(assetCode) && isNullableText(borrowerName)
    && Array.isArray(pickupConditions) && pickupConditions.every(isHistoryCondition)
    && Array.isArray(returnConditions) && returnConditions.every(isHistoryCondition)
    && (value.returned_at !== null || returnConditions.length === 0);
}

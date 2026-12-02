export interface LoanDueDate {
  itemId: string;
  dueDate: string;
}

export type StudentLoanStatus = "active" | "overdue" | "returned" | "returned_late";

interface LoanSummary {
  id: string;
  item_id: string;
  borrowed_at: string;
  due_date: string;
  returned_at: string | null;
  status: StudentLoanStatus;
}

export interface OwnLoanRecord extends LoanSummary {
  borrower_id: string;
  lab_id: number;
}

export interface StudentLoan extends LoanSummary {
  itemName: string | null;
}

const RESERVATION_STATUSES = ["pending", "confirmed", "cancelled", "fulfilled", "expired"] as const;
export type ReservationStatus = typeof RESERVATION_STATUSES[number];

type ReservationSummary = {
  id: string;
  item_id: string;
  start_at: string;
  end_at: string;
  status: ReservationStatus;
};

export interface ReservationRecord extends ReservationSummary {
  borrower_id: string;
  lab_id: number;
  canCancel?: boolean;
}

export interface Reservation extends ReservationRecord {
  status: "confirmed";
}

export interface StudentReservation extends ReservationSummary {
  itemName: string | null;
  canCancel?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isLoanSummary(value: unknown): value is LoanSummary & Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && UUID.test(row.id)
    && typeof row.item_id === "string" && UUID.test(row.item_id)
    && isTimestamp(row.borrowed_at) && isTimestamp(row.due_date)
    && (row.returned_at === null
      ? row.status === "active" || row.status === "overdue"
      : isTimestamp(row.returned_at) && (row.status === "returned" || row.status === "returned_late"));
}

export function isOwnLoanRecord(value: unknown): value is OwnLoanRecord {
  return isLoanSummary(value)
    && typeof value.borrower_id === "string" && UUID.test(value.borrower_id)
    && typeof value.lab_id === "number" && Number.isSafeInteger(value.lab_id) && value.lab_id > 0;
}

export function isStudentLoan(value: unknown): value is StudentLoan {
  return isLoanSummary(value) && (typeof value.itemName === "string" || value.itemName === null);
}

function isReservationSummary(value: unknown): value is ReservationSummary & Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && UUID.test(row.id)
    && typeof row.item_id === "string" && UUID.test(row.item_id)
    && typeof row.start_at === "string" && Number.isFinite(Date.parse(row.start_at))
    && typeof row.end_at === "string" && Number.isFinite(Date.parse(row.end_at))
    && Date.parse(row.end_at as string) > Date.parse(row.start_at as string)
    && RESERVATION_STATUSES.some(status => status === row.status);
}

export function isReservationRecord(value: unknown): value is ReservationRecord {
  return isReservationSummary(value)
    && typeof value.borrower_id === "string" && UUID.test(value.borrower_id)
    && typeof value.lab_id === "number" && Number.isSafeInteger(value.lab_id) && value.lab_id > 0
    && (value.canCancel === undefined || typeof value.canCancel === "boolean");
}

export function isReservationCancellation(value: unknown): value is { id: string; status: "cancelled" } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const result = value as Record<string, unknown>;
  return typeof result.id === "string" && UUID.test(result.id) && result.status === "cancelled";
}

export const reservationReleaseLeaseKey = (lease: string) => "loans:reservation-release:" + lease;

export function isReservation(value: unknown): value is Reservation {
  return isReservationRecord(value) && value.status === "confirmed";
}

export function isStudentReservation(value: unknown): value is StudentReservation {
  return isReservationSummary(value) && (typeof value.itemName === "string" || value.itemName === null)
    && (value.canCancel === undefined || typeof value.canCancel === "boolean");
}

export function isLoanDueDate(value: unknown): value is LoanDueDate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const dueDate = value as Record<string, unknown>;
  return typeof dueDate.itemId === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dueDate.itemId)
    && typeof dueDate.dueDate === "string"
    && Number.isFinite(Date.parse(dueDate.dueDate));
}

import { HANDOVER_ERROR_CODES, HANDOVER_ERROR_MESSAGES } from "./handover.js";

// Approved wire vocabulary only. No persistence or business implementation.
export const LOANS_ERROR_CONTRACT = {
  messages: [
    "Sign in is required.", "Permission denied.", "Invalid loan ID.", "Loan not found.",
    "Invalid return information. Check every condition.", "Equipment item not found.",
    "Only borrowed or overdue items can be returned.", "This loan has already been returned.",
    "A return is already in progress. Retry the same information later.",
    "Choose an item and valid start and end dates.", "Choose a valid equipment item or kit.",
    "Choose valid start and end dates.", "The end date must be after the start date.",
    "The start date cannot be in the past.", "Reservations can be no longer than 7 days.",
    "Reservations can start no more than 14 days in advance.",
    "This item requires approval and cannot currently be reserved through UniTrack.",
    "Equipment item not found.", "This item is not available in your laboratory.",
    "This item is not currently available for reservation.",
    "A tracked component of this kit is not currently available for reservation.",
    "This item or one of its tracked kit components is already reserved for part of those dates.",
    "Equipment is unavailable for reservation. Try again.", "Reservation could not be saved. Try again.",
    "Return information or confirming user differs from the recorded attempt.",
    "The pickup condition records are missing.", "A checked component is not in the pickup record.",
    "A component was checked more than once.", "The main item was checked more than once.",
    "Record the main item's return condition.", "Check every component from the pickup record.",
    "Equipment rejected the return operation. Verify its status before retrying.",
    "The return result needs verification. Retry the same return information or ask staff to reconcile it.",
    "Return records were not saved. Equipment was restored. Retry the same return information.",
    "Loans configuration or schema is not ready.",
    "Loans requires a direct or session-pooled database connection and explicit session-affinity acknowledgement.",
    "Loans is unavailable. Verify the return state before retrying.",
    "Invalid item IDs. Maximum batch size is 100.",
    "Only confirmed reservations awaiting pickup can be cancelled.",
    "Equipment is being returned. Try cancelling again after the return finishes.",
    "Reservation was cancelled. Retry to finish updating equipment availability.",
    ...HANDOVER_ERROR_MESSAGES,
  ],
  codes: ["unauthenticated", "forbidden", "invalid_loan", "loan_not_found", "invalid_return", "equipment_missing", "return_conflict", "equipment_rejected", "return_state_uncertain", "return_rolled_back", "loans_configuration", "loans_unavailable", "invalid_items", "invalid_reservation", "restricted_equipment", "incorrect_lab", "equipment_unavailable", "reservation_conflict", "reservation_equipment_unavailable", "reservation_unavailable", "reservation_not_cancellable", "reservation_return_in_progress", "reservation_release_pending", ...HANDOVER_ERROR_CODES],
} as const;

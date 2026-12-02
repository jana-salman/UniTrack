export interface ApiError { error: string; code?: string }
export interface HealthResponse { service: string; status: string; version: string }

// Matches the existing profile roles in apps/web/lib/auth/model.ts.
export const PROFILE_ROLES = ["student", "lab_assistant", "professor", "lab_manager"] as const;
export type ProfileRole = (typeof PROFILE_ROLES)[number];
export function isProfileRole(value: unknown): value is ProfileRole {
  return typeof value === "string" && PROFILE_ROLES.includes(value as ProfileRole);
}

export interface UserIdentity {
  kind: "user";
  sub: string;
  role: ProfileRole;
  lab_id: number;
  rid: string;
}
export interface ServiceIdentity {
  kind: "service";
  sub: "gateway" | "loans";
  role: "service";
  lab_id: null;
  rid: string;
}
export type InternalIdentity = UserIdentity | ServiceIdentity;

// Both services use this key on the same PostgreSQL database.
export const loanReturnLockKey = (loanId: string) => "loans:return:" + loanId.toLowerCase();
export const overdueLeaseKey = (lease: string) => "loans:overdue:" + lease.toLowerCase();

export {
  EQUIPMENT_ERROR_CONTRACT,
  EQUIPMENT_STATUSES,
  isCatalogueItem,
  isEquipmentComponentSnapshot,
  isEquipmentHistoryLabels,
  isEquipmentItemSnapshot,
  isEquipmentStatus,
  isEquipmentStatusChangeResult,
} from "./equipment.js";
export type {
  CatalogueItem,
  EquipmentComponentSnapshot,
  EquipmentHistoryLabels,
  EquipmentItemSnapshot,
  EquipmentStatus,
  EquipmentStatusChangeResult,
} from "./equipment.js";

export { isUserProfile, isProfileId, isProfileName, USERS_ERROR_CONTRACT } from "./users.js";
export type { UserProfile, ProfileName } from "./users.js";

export { isConditionStatus, isReturnDetails, isReturnOutcome, isReturnHistory, isOwnReturnProblem, isStudentReturnProblem } from "./returns.js";
export type { RecordedReturnCondition, ReturnHistory, ReturnProblemCondition, OwnReturnProblem, StudentReturnProblem } from "./returns.js";
export type { ConditionStatus, ReturnLoan, ReturnLoanWire, ReturnDetails, PickupCondition, ReturnConditionInput, ConfirmReturnInput, ReturnOutcome } from "./returns.js";

export { isLoanDueDate, isOwnLoanRecord, isReservation, isReservationCancellation, isReservationRecord, isStudentLoan, isStudentReservation, LOANS_ERROR_CONTRACT, reservationReleaseLeaseKey } from "./loans.js";
export type { LoanDueDate, OwnLoanRecord, Reservation, ReservationRecord, ReservationStatus, StudentLoan, StudentLoanStatus, StudentReservation } from "./loans.js";

export { BORROWING_HISTORY_ROLES, isBorrowingHistoryRole, isBorrowingHistoryRecord, isBorrowingHistoryEntry } from "./borrowing-history.js";
export type { BorrowingHistoryRecord, BorrowingHistoryEntry, HistoryCondition } from "./borrowing-history.js";

export {
  HANDOVER_CONDITION_LABELS,
  HANDOVER_MAX_ROWS,
  HANDOVER_NOTES_MAX_LENGTH,
  HANDOVER_NOTE_REQUIRED_CONDITIONS,
  HANDOVER_NOTE_REQUIRED_MESSAGE,
  canonicalChecklist,
  handoverNoteRequired,
  hasRequiredHandoverNote,
  isBorrowerVerification,
  isEligibleBorrower,
  isChecklistComponentSource,
  isHandoverDetails,
  isHandoverOutcome,
  isHandoverPending,
  isInterruptedHandover,
} from "./handover.js";
export type {
  BorrowerVerification,
  ChecklistComponentSource,
  CompletedHandoverWire,
  ConfirmHandoverInput,
  HandoverPending,
  HandoverPendingState,
  InterruptedHandover,
  HandoverConditionInput,
  HandoverDetails,
  HandoverOutcome,
  HandoverReservationWire,
} from "./handover.js";

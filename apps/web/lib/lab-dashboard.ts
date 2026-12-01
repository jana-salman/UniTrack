import type { ReservationStatus } from "@unitrack/contracts";

export const LAB_TIME_ZONE = "Asia/Beirut";

export type DashboardItem = {
  id: string;
  name: string;
  assetCode: string;
  status: string;
};

export type DashboardReservation = {
  id: string;
  item: DashboardItem;
  borrower: string | null;
  startAt: string;
  endAt: string;
  status: ReservationStatus;
  canOpenHandover: boolean;
};

export type DashboardLoan = {
  id: string;
  item: DashboardItem;
  borrower: string | null;
  dueAt: string;
  overdue: boolean;
};

export type DashboardData = {
  pickups: DashboardReservation[];
  expectedReturns: DashboardLoan[];
  overdue: DashboardLoan[];
  inspections: (DashboardItem & { returnRecordId: string | null })[];
  borrowed: DashboardLoan[];
  search: {
    reservations: DashboardReservation[];
    items: DashboardItem[];
    students: string[];
  } | null;
};

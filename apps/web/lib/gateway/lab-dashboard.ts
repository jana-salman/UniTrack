import "server-only";
import {
  EQUIPMENT_ERROR_CONTRACT,
  isCatalogueItem,
  isLoanDueDate,
  isProfileId,
  isProfileName,
  isReservationRecord,
  type UserIdentity,
} from "@unitrack/contracts";
import { AuthorizationError } from "@/lib/auth/errors";
import { LAB_TIME_ZONE, type DashboardData, type DashboardItem } from "@/lib/lab-dashboard";
import { createServiceCaller } from "./call-service";
import { callLoans, trustedIdentity } from "./loans";
import { callUsers } from "./users-client";

const day = new Intl.DateTimeFormat("en-GB", { timeZone: LAB_TIME_ZONE, dateStyle: "short" });
const noStore = { "Cache-Control": "private, no-store" };
const searchLimit = 25;

function isActiveLoan(value: unknown): value is ActiveLoan {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.kind === "loan" && isProfileId(row.id) && isProfileId(row.borrower_id)
    && isLoanDueDate({ itemId: row.item_id, dueDate: row.due_date })
    && typeof row.lab_id === "number";
}

type ActiveLoan = { id: string; item_id: string; borrower_id: string; lab_id: number; due_date: string };
type ReturnRecord = { id: string; item_id: string; lab_id: number };

function isReturnRecord(value: unknown): value is ReturnRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.kind === "return" && isProfileId(row.id) && isProfileId(row.item_id)
    && typeof row.lab_id === "number";
}

async function readRows<T>(response: Response, validate: (row: unknown) => row is T): Promise<T[]> {
  const data: unknown = response.ok ? await response.json() : null;
  if (!Array.isArray(data) || !data.every(validate)) throw new Error("Invalid dashboard service response");
  return data;
}

async function borrowerNames(ids: string[], identity: UserIdentity) {
  const names = new Map<string, string>();
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const response = await callUsers("/profiles/batch?ids=" + encodeURIComponent(batch.join(",")), identity);
    const profiles = await readRows(response, isProfileName);
    for (const profile of profiles) {
      if (!batch.includes(profile.id)) throw new Error("Unexpected borrower");
      names.set(profile.id, profile.full_name);
    }
  }
  return names;
}

export async function forwardLabDashboard(request: Request): Promise<Response> {
  try {
    const identity = await trustedIdentity(request);
    if (identity.role !== "lab_assistant") {
      return Response.json({ error: "Permission denied." }, { status: 403, headers: noStore });
    }
    const query = new URL(request.url).searchParams.get("q")?.trim().toLowerCase() ?? "";
    if (query.length > 100) {
      return Response.json({ error: "Enter a search term of up to 100 characters." }, { status: 400, headers: noStore });
    }
    const now = new Date();
    const today = day.format(now);
    const callEquipment = createServiceCaller({
      baseUrl: process.env.EQUIPMENT_SERVICE_URL ?? "",
      secret: process.env.INTERNAL_JWT_SECRET ?? "",
      errorContract: EQUIPMENT_ERROR_CONTRACT,
    });
    const [custodyResponse, itemResponse, studentResponse] = await Promise.all([
      callLoans(query ? "/dashboard?history=1" : "/dashboard", identity),
      callEquipment("/items", identity),
      query ? callUsers("/profiles/student-search?q=" + encodeURIComponent(query), identity) : null,
    ]);
    const custody: unknown = custodyResponse.ok ? await custodyResponse.json() : null;
    if (!Array.isArray(custody) || custody.some(row =>
      (!isReservationRecord(row) && !isActiveLoan(row) && !isReturnRecord(row)) || row.lab_id !== identity.lab_id)) {
      throw new Error("Invalid custody response");
    }
    const catalogue = await readRows(itemResponse, isCatalogueItem);
    const students = studentResponse ? await readRows(studentResponse, isProfileName) : [];
    const studentIds = new Set(students.map(student => student.id));
    const items: DashboardItem[] = catalogue.map(({ id, name, assetCode, status }) => ({ id, name, assetCode, status }));
    const byId = new Map(items.map(item => [item.id, item]));
    const itemFor = (id: string) => byId.get(id) ?? { id, name: "Equipment label unavailable", assetCode: id, status: "" };
    const matches = (...values: string[]) => values.some(value => value.toLowerCase().includes(query));
    const reservations = custody.filter(isReservationRecord);
    const loans = custody.filter(isActiveLoan);
    const latestReturns = new Map(custody.filter(isReturnRecord).map(row => [row.item_id, row.id]));
    const pickups = reservations.filter(row =>
      row.status === "confirmed" && Date.parse(row.end_at) > now.getTime()
      && day.format(new Date(row.start_at)) === today);
    const results = query ? reservations.filter(row => {
      const item = itemFor(row.item_id);
      return studentIds.has(row.borrower_id) || matches(row.id, item.id, item.name, item.assetCode);
    }).slice(0, searchLimit) : [];
    const names = await borrowerNames([...new Set([...pickups, ...loans, ...results].map(row => row.borrower_id))], identity);
    const borrowed = loans.map(row => ({
      id: row.id,
      item: itemFor(row.item_id),
      borrower: names.get(row.borrower_id) ?? null,
      dueAt: row.due_date,
      overdue: Date.parse(row.due_date) < now.getTime(),
    }));
    const reservationView = (row: typeof reservations[number]) => ({
      id: row.id,
      item: itemFor(row.item_id),
      borrower: names.get(row.borrower_id) ?? null,
      startAt: row.start_at,
      endAt: row.end_at,
      status: row.status,
      canOpenHandover: row.status === "confirmed"
        && Date.parse(row.start_at) <= now.getTime() && Date.parse(row.end_at) > now.getTime(),
    });

    const data: DashboardData = {
      pickups: pickups.map(reservationView),
      expectedReturns: borrowed.filter(loan => day.format(new Date(loan.dueAt)) === today),
      overdue: borrowed.filter(loan => loan.overdue),
      inspections: items.filter(item => item.status === "Inspection Required").map(item => ({
        ...item, returnRecordId: latestReturns.get(item.id) ?? null,
      })),
      borrowed,
      search: query ? {
        reservations: results.map(reservationView),
        items: items.filter(item => matches(item.id, item.name, item.assetCode)).slice(0, searchLimit),
        students: [...new Set(students.map(student => student.full_name))],
      } : null,
    };
    return Response.json(data, { headers: { ...noStore, "X-Request-Id": identity.rid } });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers: noStore });
    }
    return Response.json({ error: "The lab dashboard is temporarily unavailable." }, { status: 503, headers: noStore });
  }
}

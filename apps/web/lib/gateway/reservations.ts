import "server-only";
import { EQUIPMENT_ERROR_CONTRACT, isEquipmentItemSnapshot, isReservationRecord, type StudentReservation, type UserIdentity } from "@unitrack/contracts";
import { AuthorizationError } from "@/lib/auth/errors";
import { createServiceCaller } from "./call-service";
import { callLoans, trustedIdentity } from "./loans";

async function itemNames(ids: string[], identity: UserIdentity) {
  const names = new Map<string, string>();
  if (!ids.length) return names;

  let callEquipment: ReturnType<typeof createServiceCaller>;
  try {
    callEquipment = createServiceCaller({ baseUrl: process.env.EQUIPMENT_SERVICE_URL ?? "", secret: process.env.INTERNAL_JWT_SECRET ?? "", errorContract: EQUIPMENT_ERROR_CONTRACT });
  } catch {
    return names;
  }
  // Use Equipment's existing same-lab lookup. Item IDs alone are a usable fallback.
  for (let offset = 0; offset < ids.length; offset += 100) {
    const batch = ids.slice(offset, offset + 100);
    const response = await callEquipment("/items/batch?ids=" + encodeURIComponent(batch.join(",")), identity);
    const items: unknown = response.ok ? await response.json() : null;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (isEquipmentItemSnapshot(item) && item.lab_id === identity.lab_id && batch.includes(item.id)) {
        names.set(item.id, item.name);
      }
    }
  }
  return names;
}

export async function forwardOwnReservations(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    const identity = await trustedIdentity(request);
    headers.set("X-Request-Id", identity.rid);
    if (identity.role !== "student") return Response.json({ error: "Permission denied." }, { status: 403, headers });

    const response = await callLoans("/reservations", identity);
    if (!response.ok) {
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || !rows.every(isReservationRecord) || rows.some(row => row.borrower_id !== identity.sub || row.lab_id !== identity.lab_id)) {
      return Response.json({ error: "Invalid service response." }, { status: 502, headers });
    }
    const names = await itemNames([...new Set(rows.map(row => row.item_id))], identity);
    const reservations: StudentReservation[] = rows.map(({ id, item_id, start_at, end_at, status }) => ({
      id, item_id, start_at, end_at, status, itemName: names.get(item_id) ?? null,
    }));
    return Response.json(reservations, { headers });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    return Response.json({ error: "Reservations are temporarily unavailable." }, { status: 503, headers });
  }
}

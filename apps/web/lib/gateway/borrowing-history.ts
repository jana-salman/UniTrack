import "server-only";
import {
  EQUIPMENT_ERROR_CONTRACT,
  isBorrowingHistoryRecord,
  isBorrowingHistoryRole,
  isEquipmentHistoryLabels,
  isProfileName,
  type BorrowingHistoryEntry,
  type EquipmentHistoryLabels,
  type RecordedReturnCondition,
} from "@unitrack/contracts";
import { AuthorizationError } from "@/lib/auth/errors";
import { createServiceCaller } from "./call-service";
import { callLoans, trustedIdentity } from "./loans";
import { callUsers } from "./users-client";

async function getLabels<T extends { id: string }>(
  ids: string[],
  request: (query: string) => Promise<Response>,
  validate: (row: unknown) => row is T,
): Promise<Map<string, T>> {
  const labels = new Map<string, T>();
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += 100) {
    const batch = unique.slice(offset, offset + 100);
    const response = await request(encodeURIComponent(batch.join(","))).catch(() => null);
    const rows: unknown = response?.ok ? await response.json().catch(() => null) : null;
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (validate(row) && batch.includes(row.id)) labels.set(row.id, row);
    }
  }
  return labels;
}

export async function forwardBorrowingHistory(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    const identity = await trustedIdentity(request);
    headers.set("X-Request-Id", identity.rid);
    if (!isBorrowingHistoryRole(identity.role)) {
      return Response.json({ error: "Permission denied." }, { status: 403, headers });
    }

    const response = await callLoans("/loans/history", identity);
    if (!response.ok) {
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || !rows.every(isBorrowingHistoryRecord) || rows.some(row => row.lab_id !== identity.lab_id)) {
      return Response.json({ error: "Invalid service response." }, { status: 502, headers });
    }

    const [items, people] = await Promise.all([
      getLabels(rows.map(row => row.item_id), async query => {
        const callEquipment = createServiceCaller({
          baseUrl: process.env.EQUIPMENT_SERVICE_URL ?? "",
          secret: process.env.INTERNAL_JWT_SECRET ?? "",
          errorContract: EQUIPMENT_ERROR_CONTRACT,
        });
        return callEquipment("/items/batch?include=history-labels&ids=" + query, identity);
      }, (value): value is EquipmentHistoryLabels =>
        isEquipmentHistoryLabels(value) && value.lab_id === identity.lab_id),
      getLabels(rows.map(row => row.borrower_id), query => callUsers("/profiles/batch?ids=" + query, identity), isProfileName),
    ]);

    const history: BorrowingHistoryEntry[] = rows.map(row => {
      const equipment = items.get(row.item_id);
      const componentNames = new Map(equipment?.components.map(({ id, component_name }) => [id, component_name]));
      const condition = ({ id, kitComponentId, conditionStatus, notes, recordedAt }: RecordedReturnCondition) => ({
        id, kitComponentId, conditionStatus, notes, recordedAt,
        componentName: kitComponentId === null ? null : componentNames.get(kitComponentId) ?? null,
      });
      return {
        id: row.id, item_id: row.item_id, borrowed_at: row.borrowed_at, due_date: row.due_date,
        returned_at: row.returned_at, status: row.status,
        itemName: equipment?.name ?? null, assetCode: equipment?.asset_code ?? null,
        borrowerName: people.get(row.borrower_id)?.full_name ?? null,
        pickupConditions: row.pickupConditions.map(condition), returnConditions: row.returnConditions.map(condition),
      };
    });
    return Response.json(history, { headers });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    }
    return Response.json({ error: "Borrowing history is temporarily unavailable." }, { status: 503, headers });
  }
}

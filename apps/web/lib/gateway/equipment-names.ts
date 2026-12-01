import "server-only";
import { EQUIPMENT_ERROR_CONTRACT, isEquipmentItemSnapshot, type UserIdentity } from "@unitrack/contracts";
import { createServiceCaller } from "./call-service";

export async function equipmentNames(ids: string[], identity: UserIdentity) {
  const names = new Map<string, string>();
  if (!ids.length) return names;

  let callEquipment: ReturnType<typeof createServiceCaller>;
  try {
    callEquipment = createServiceCaller({ baseUrl: process.env.EQUIPMENT_SERVICE_URL ?? "", secret: process.env.INTERNAL_JWT_SECRET ?? "", errorContract: EQUIPMENT_ERROR_CONTRACT });
  } catch {
    return names;
  }

  // Preserve the owned item identifier when Equipment has no same-lab label.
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

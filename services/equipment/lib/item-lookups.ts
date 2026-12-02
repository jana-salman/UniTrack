import type { EquipmentComponentSnapshot, EquipmentHistoryLabels } from "@unitrack/contracts";
import { getDatabasePool } from "./db";
export const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function getItemsByIds(ids: string[], labId: number) {
  if (!ids.length) return [];
  const result = await getDatabasePool().query(
    'SELECT id, asset_code, name, status, lab_id, condition, is_restricted FROM public.equipment_items WHERE id = ANY($1::uuid[]) AND lab_id = $2 ORDER BY id', [ids, labId]);
  return result.rows;
}
export async function getItem(id: string, labId: number) {
  return (await getItemsByIds([id], labId))[0] ?? null;
}

export async function getHistoryLabels(ids: string[], labId: number): Promise<EquipmentHistoryLabels[]> {
  const items = await getItemsByIds(ids, labId);
  if (!items.length) return [];
  // Include inactive components so their recorded custody history remains understandable.
  const { rows } = await getDatabasePool().query<EquipmentComponentSnapshot & { kit_item_id: string }>(
    `SELECT c.kit_item_id, c.id, c.component_name
       FROM public.kit_components c
       JOIN public.kits k ON k.item_id = c.kit_item_id AND k.lab_id = c.lab_id
      WHERE c.kit_item_id = ANY($1::uuid[]) AND c.lab_id = $2
      ORDER BY c.component_name, c.id`,
    [items.map(item => item.id), labId],
  );
  const labels = new Map<string, EquipmentComponentSnapshot[]>();
  for (const { kit_item_id, id, component_name } of rows) {
    const component = { id, component_name };
    const group = labels.get(kit_item_id);
    if (group) group.push(component);
    else labels.set(kit_item_id, [component]);
  }
  return items.map(({ id, lab_id, name, asset_code }) => ({
    id, lab_id, name, asset_code, components: labels.get(id) ?? [],
  }));
}

export async function findItemByIdentifier(
  identifier: string,
  labId: number
) {
  const value = identifier.trim();

  if (!value || value.length > 100) {
    return null;
  }

  const uuid = ITEM_ID.test(value) ? value : null;

  const result = await getDatabasePool().query(
    `SELECT id, asset_code, name, serial_number,
            status, condition, is_restricted, lab_id
     FROM public.equipment_items
     WHERE lab_id = $2
       AND (
         id = $3::uuid
         OR asset_code = $1
         OR serial_number = $1
       )
     ORDER BY
       CASE
         WHEN id = $3::uuid THEN 0
         WHEN asset_code = $1 THEN 1
         ELSE 2
       END
     LIMIT 1`,
    [value, labId, uuid]
  );

  return result.rows[0] ?? null;
}

export async function getComponents(itemId: string, labId: number) {
  const result = await getDatabasePool().query(
    'SELECT c.id, c.component_name, c.quantity_required, c.tracked_item_id, c.is_required, c.is_active FROM public.kit_components c JOIN public.kits k ON k.item_id = c.kit_item_id AND k.lab_id = c.lab_id WHERE c.kit_item_id = $1 AND c.lab_id = $2 ORDER BY c.component_name, c.id', [itemId, labId]);
  return result.rows;
}

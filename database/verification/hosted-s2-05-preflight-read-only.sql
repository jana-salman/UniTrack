-- Run at the confirmed 006 boundary, before approving S2-05.
-- Produces aggregate counts only. Any nonzero result is an owner review gate.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';

WITH confirmed_resources AS (
  SELECT id AS reservation_id, item_id AS resource_item_id, start_at, end_at
    FROM public.reservations WHERE status = 'confirmed'
  UNION
  SELECT reservation.id, component.tracked_item_id, reservation.start_at, reservation.end_at
    FROM public.reservations reservation
    JOIN public.kit_components component ON component.kit_item_id = reservation.item_id
                                       AND component.lab_id = reservation.lab_id
    WHERE reservation.status = 'confirmed' AND component.is_active
      AND component.tracked_item_id IS NOT NULL
), conflicts AS (
  SELECT 'kit_main_lab_mismatch' AS check_name, count(*) AS affected
    FROM public.kits kit
    LEFT JOIN public.equipment_items item ON item.id = kit.item_id
    WHERE item.id IS NULL OR kit.lab_id IS DISTINCT FROM item.lab_id
  UNION ALL
  SELECT 'component_lab_mismatch', count(*)
    FROM public.kit_components component
    LEFT JOIN public.kits kit ON kit.item_id = component.kit_item_id
    LEFT JOIN public.equipment_items item ON item.id = component.tracked_item_id
    WHERE kit.item_id IS NULL OR component.lab_id IS DISTINCT FROM kit.lab_id
      OR (component.tracked_item_id IS NOT NULL
          AND (item.id IS NULL OR item.lab_id IS DISTINCT FROM kit.lab_id))
  UNION ALL
  SELECT 'nested_tracked_component_kit', count(*)
    FROM public.kit_components component
    JOIN public.kits nested ON nested.item_id = component.tracked_item_id
  UNION ALL
  SELECT 'duplicate_active_tracked_component_pairs', count(*)
    FROM (
      SELECT kit_item_id, tracked_item_id FROM public.kit_components
      WHERE is_active AND tracked_item_id IS NOT NULL
      GROUP BY kit_item_id, tracked_item_id HAVING count(*) > 1
    ) duplicates
  UNION ALL
  SELECT 'overlapping_confirmed_reservation_resource_pairs', count(*)
    FROM confirmed_resources earlier
    JOIN confirmed_resources later ON later.resource_item_id = earlier.resource_item_id
                                  AND earlier.reservation_id < later.reservation_id
                                  AND earlier.start_at < later.end_at AND later.start_at < earlier.end_at
)
SELECT check_name, affected FROM conflicts ORDER BY check_name;

COMMIT;

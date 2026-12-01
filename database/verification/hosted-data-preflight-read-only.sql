-- Run only after the baseline tables and columns have been confirmed.
-- These probes emit booleans, never affected identifiers or records.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;

SELECT EXISTS (
         SELECT FROM public.loans WHERE returned_at IS NULL
         GROUP BY item_id HAVING count(*) > 1
       ) AS duplicate_open_loans,
       EXISTS (
         SELECT FROM public.reservations a JOIN public.reservations b
           ON a.id < b.id AND a.item_id = b.item_id
           AND a.start_at < b.end_at AND b.start_at < a.end_at
         WHERE a.status = 'confirmed' AND b.status = 'confirmed'
       ) AS overlapping_confirmed_reservations,
       EXISTS (
         SELECT FROM public.kit_components c
         JOIN public.kits k ON k.item_id = c.kit_item_id
         WHERE c.lab_id IS DISTINCT FROM k.lab_id
       ) AS mixed_lab_kit_components,
       EXISTS (
         SELECT FROM public.profiles p LEFT JOIN public.labs l ON p.lab_id = l.id
         WHERE l.id IS NULL
       ) AS profiles_missing_lab;
ROLLBACK;

-- Run after confirming the baseline catalog. Report counts only.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;

SELECT 'invalid_profile_role_or_state' AS check_name, count(*) AS affected
FROM public.profiles
WHERE role IS NULL OR role NOT IN ('student','lab_assistant','professor','lab_manager') OR is_active IS NULL
UNION ALL
SELECT 'duplicate_normalized_profile_emails', count(*) FROM (
    SELECT lower(btrim(university_email)) FROM public.profiles
    WHERE university_email IS NOT NULL GROUP BY 1 HAVING count(*) > 1
) duplicates
UNION ALL
SELECT 'invalid_reservation_status_or_window', count(*) FROM public.reservations
WHERE status IS NULL OR status NOT IN ('pending','confirmed','cancelled','fulfilled','expired')
   OR start_at IS NULL OR end_at IS NULL OR end_at <= start_at
UNION ALL
SELECT 'reservation_missing_reference', count(*) FROM public.reservations r
LEFT JOIN public.equipment_items i ON i.id = r.item_id
LEFT JOIN public.profiles p ON p.id = r.borrower_id
LEFT JOIN public.labs l ON l.id = r.lab_id
WHERE i.id IS NULL OR p.id IS NULL OR l.id IS NULL
UNION ALL
SELECT 'loan_missing_reference', count(*) FROM public.loans o
LEFT JOIN public.equipment_items i ON i.id = o.item_id
LEFT JOIN public.profiles p ON p.id = o.borrower_id
LEFT JOIN public.labs l ON l.id = o.lab_id
WHERE i.id IS NULL OR p.id IS NULL OR l.id IS NULL
UNION ALL
SELECT 'loan_reservation_mismatch', count(*) FROM public.loans o
LEFT JOIN public.reservations r ON r.id = o.reservation_id
WHERE o.reservation_id IS NOT NULL AND (
    r.id IS NULL OR r.item_id IS DISTINCT FROM o.item_id
    OR r.borrower_id IS DISTINCT FROM o.borrower_id OR r.lab_id IS DISTINCT FROM o.lab_id
)
UNION ALL
SELECT 'invalid_loan_timestamps', count(*) FROM public.loans
WHERE borrowed_at IS NULL OR due_date IS NULL OR due_date <= borrowed_at OR returned_at < borrowed_at
UNION ALL
SELECT 'condition_record_missing_reference', count(*) FROM public.condition_records c
LEFT JOIN public.loans o ON o.id = c.loan_id
LEFT JOIN public.equipment_items i ON i.id = c.item_id
LEFT JOIN public.kit_components k ON k.id = c.kit_component_id
LEFT JOIN public.labs l ON l.id = c.lab_id
WHERE o.id IS NULL OR i.id IS NULL OR l.id IS NULL OR (c.kit_component_id IS NOT NULL AND k.id IS NULL)
UNION ALL
SELECT 'returned_loan_without_return_evidence_review_legacy', count(*) FROM public.loans o
WHERE o.returned_at IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.condition_records c WHERE c.loan_id = o.id AND c.phase = 'return'
);
ROLLBACK;

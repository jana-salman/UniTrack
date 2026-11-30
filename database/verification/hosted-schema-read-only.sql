-- Operator-owned, read-only catalog inventory. Output contains no row data.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;

SELECT current_setting('server_version_num')::integer AS server_version_num,
       to_regclass('auth.users') IS NOT NULL AS auth_users_present;

WITH expected(migration, kind, relation, object) AS (
    VALUES
      ('002', 'column', 'profiles', 'lab_id'),
      ('002', 'column', 'equipment_items', 'lab_id'),
      ('002', 'column', 'equipment_status_history', 'lab_id'),
      ('002', 'column', 'loans', 'returned_at'),
      ('002', 'index', 'loans', 'loans_one_active_per_item'),
      ('002', 'trigger', 'loans', 'loans_prevent_delete'),
      ('002', 'trigger', 'condition_records', 'condition_records_prevent_delete'),
      ('002', 'trigger', 'equipment_status_history', 'equipment_status_history_immutable'),
      ('C430PRJCT-41', 'column', 'equipment_status_history', 'request_key'),
      ('C430PRJCT-41', 'index', 'equipment_status_history', 'equipment_status_history_request_key_unique'),
      ('003', 'column', 'equipment_status_history', 'request_fingerprint'),
      ('004', 'column', 'loans', 'return_operation'),
      ('005', 'column', 'equipment_items', 'status_request_key'),
      ('005', 'trigger', 'equipment_items', 'equipment_status_owner_clear'),
      ('005', 'trigger', 'equipment_status_history', 'equipment_status_owner_record'),
      ('006', 'relation', 'profiles', 'profiles'),
      ('S2-02', 'exclusion', 'reservations', 'reservations_no_overlapping_confirmed'),
      ('C430PRJCT-40', 'column', 'loans', 'student_confirmed_at'),
      ('C430PRJCT-40', 'column', 'loans', 'university_id_verified_at'),
      ('C430PRJCT-40', 'column', 'loans', 'university_id_verified_by'),
      ('C430PRJCT-40', 'column', 'reservations', 'handover_operation'),
      ('C430PRJCT-40', 'trigger', 'loans', 'loans_student_confirmation_immutable'),
      ('C430PRJCT-40', 'constraint', 'loans', 'loans_university_id_verification_pair'),
      ('007', 'trigger', 'loans', 'loans_protect_updates'),
      ('007', 'trigger', 'condition_records', 'condition_records_prevent_update'),
      ('007', 'deferred', 'loans', 'loans_require_completed_return_at_commit'),
      ('S2-05', 'index', 'kit_components', 'kit_components_active_tracked_item_unique'),
      ('S2-05', 'trigger', 'kits', 'kits_validate_main_lab'),
      ('S2-05', 'exclusion', 'reservation_resources', 'reservation_resources_no_overlapping_confirmed'),
      ('S2-05', 'trigger', 'reservations', 'reservations_sync_resource_status'),
      ('S2-01 status', 'trigger', 'reservations', 'reservations_protect_status_transition')
), inventory AS (
    SELECT e.*, to_regclass(format('public.%I', e.relation)) AS relation_id FROM expected e
)
SELECT migration, relation, object,
       CASE kind
         WHEN 'relation' THEN relation_id IS NOT NULL
         WHEN 'column' THEN EXISTS (
           SELECT FROM pg_attribute WHERE attrelid = relation_id AND attname = object AND NOT attisdropped
         )
         WHEN 'index' THEN EXISTS (
           SELECT FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
           WHERE i.indrelid = relation_id AND c.relname = object AND i.indisready AND i.indisvalid AND i.indisunique
         )
         WHEN 'exclusion' THEN EXISTS (
           SELECT FROM pg_constraint WHERE conrelid = relation_id AND conname = object AND convalidated AND contype = 'x'
         )
         WHEN 'constraint' THEN EXISTS (
           SELECT FROM pg_constraint WHERE conrelid = relation_id AND conname = object AND convalidated
         )
         ELSE EXISTS (
           SELECT FROM pg_trigger
           WHERE tgrelid = relation_id AND tgname = object AND tgenabled IN ('O', 'A')
                 AND NOT tgisinternal AND (kind <> 'deferred' OR (tgdeferrable AND tginitdeferred))
         )
       END AS signature_present
FROM inventory
ORDER BY migration, relation, object;

SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, r.rolname AS owner_role,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = c.oid AND contype = 'p') AS primary_keys,
       (SELECT count(*) FROM pg_constraint WHERE conrelid = c.oid AND contype = 'f') AS foreign_keys,
       (SELECT count(*) FROM pg_policy WHERE polrelid = c.oid) AS policies
FROM pg_class c
JOIN pg_roles r ON r.oid = c.relowner
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('profiles','labs','equipment_categories','equipment_items','kits','kit_components',
                    'equipment_status_history','reservations','reservation_resources','loans','condition_records')
ORDER BY c.relname;

WITH runtime(service) AS (VALUES ('users'), ('equipment'), ('loans')),
roles AS (
    SELECT service, r.*
    FROM runtime
    LEFT JOIN pg_roles r ON r.rolname IN ('unitrack_' || service || '_runtime', 'unitrack_' || service || '_dev')
)
SELECT service, rolname AS candidate,
       COALESCE(rolcanlogin AND rolinherit AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
         AND NOT EXISTS (SELECT FROM pg_database WHERE datdba = roles.oid)
         AND EXISTS (
           SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
           WHERE m.member = roles.oid AND g.rolname = 'unitrack_' || service || '_service'
             AND m.inherit_option AND NOT m.admin_option
         )
         AND NOT EXISTS (
           SELECT FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
           WHERE m.member = roles.oid AND (g.rolname <> 'unitrack_' || service || '_service' OR m.admin_option)
         ), false) AS restricted_role_shape
FROM roles ORDER BY service, candidate;
WITH loans_group AS (
    SELECT to_regrole('unitrack_loans_service') AS role_oid,
           to_regclass('public.reservations') AS reservations,
           to_regclass('public.loans') AS loans
)
SELECT COALESCE(has_column_privilege(role_oid, reservations, a.attnum, 'UPDATE'), false) AS reservation_status_update,
       COALESCE(has_column_privilege(role_oid, reservations, b.attnum, 'INSERT'), false) AS reservation_item_insert,
       COALESCE(has_column_privilege(role_oid, loans, c.attnum, 'UPDATE'), false) AS loan_return_update,
       NOT COALESCE(has_column_privilege(role_oid, loans, d.attnum, 'UPDATE'), false) AS loan_custody_update_denied,
       EXISTS (SELECT FROM pg_policy WHERE polrelid = reservations
               AND polname = 'unitrack_loans_service_reservations_insert' AND polcmd = 'a') AS reservation_insert_policy
FROM loans_group
LEFT JOIN pg_attribute a ON a.attrelid = reservations AND a.attname = 'status' AND NOT a.attisdropped
LEFT JOIN pg_attribute b ON b.attrelid = reservations AND b.attname = 'item_id' AND NOT b.attisdropped
LEFT JOIN pg_attribute c ON c.attrelid = loans AND c.attname = 'returned_at' AND NOT c.attisdropped
LEFT JOIN pg_attribute d ON d.attrelid = loans AND d.attname = 'borrower_id' AND NOT d.attisdropped;
ROLLBACK;

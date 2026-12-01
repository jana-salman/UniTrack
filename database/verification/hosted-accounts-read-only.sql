-- Use an owner-only SQL session. Add six SELECT rows to expected using the
-- original private baseline (UUID, email, role, lab ID, active flag).
-- Keep the edited copy and inputs out of Git, chat, and shared logs.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;

WITH expected(id, email, role, lab_id, is_active) AS (
    SELECT NULL::uuid, NULL::text, NULL::text, NULL::integer, NULL::boolean WHERE false
    -- UNION ALL SELECT '<original uuid>'::uuid, '<original email>', '<role>', <lab id>, <true or false>
), compared AS (
    SELECT e.id,
           a.id IS NOT NULL AND lower(a.email) = lower(e.email) AS auth_matches,
           p.id IS NOT NULL AND lower(p.university_email) = lower(e.email) AS profile_matches,
           p.role = e.role AS role_matches,
           l.id IS NOT NULL AND p.lab_id = e.lab_id AS lab_matches,
           p.is_active = e.is_active AS active_matches,
           lower(split_part(e.email, '@', 2)) IN ('mail.aub.edu', 'aub.edu.lb') AS approved_domain
    FROM expected e
    LEFT JOIN auth.users a ON a.id = e.id
    LEFT JOIN public.profiles p ON p.id = e.id
    LEFT JOIN public.labs l ON l.id = p.lab_id
)
SELECT count(*) AS supplied, count(DISTINCT id) AS distinct_ids,
       count(*) FILTER (WHERE auth_matches) AS auth_matches,
       count(*) FILTER (WHERE profile_matches) AS profile_matches,
       count(*) FILTER (WHERE role_matches) AS role_matches,
       count(*) FILTER (WHERE lab_matches) AS lab_matches,
       count(*) FILTER (WHERE active_matches) AS active_matches,
       count(*) FILTER (WHERE approved_domain) AS approved_domains,
       count(*) = 6 AND count(DISTINCT id) = 6
         AND bool_and(COALESCE(auth_matches AND profile_matches AND role_matches
                           AND lab_matches AND active_matches AND approved_domain, false)) AS all_six_match
FROM compared;
ROLLBACK;

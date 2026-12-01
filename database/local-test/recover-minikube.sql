-- Run through recover-minikube.ps1 against the disposable Compose socket only.
-- The PowerShell caller supplies a transaction and validated synthetic mapping.
\if :inspect
SET TRANSACTION READ ONLY;
\elif :repair
\else
SET TRANSACTION READ ONLY;
\endif

DO $$
BEGIN
  IF current_database() <> 'unitrack_test' OR session_user <> 'unitrack_local_test'
     OR inet_client_addr() IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM public.labs WHERE id = 7001 AND code = 'LOCAL-TEST')
     OR (SELECT count(*) FROM pg_roles WHERE rolname IN
          ('unitrack_users_service','unitrack_equipment_service','unitrack_loans_service')
          AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls) <> 3
     OR NOT EXISTS (
          SELECT 1 FROM pg_attribute
          WHERE attrelid = 'public.loans'::regclass AND attname = 'student_confirmed_at' AND NOT attisdropped
        )
  THEN
    RAISE EXCEPTION 'Expected the migrated disposable database and synthetic baseline';
  END IF;
END
$$;

\if :repair
DO $$
BEGIN
  -- The first host rule that could match the bootstrap login must reject it
  -- from all addresses and databases. No password or HBA contents are emitted.
  IF NOT EXISTS (
    SELECT 1 FROM (
      SELECT * FROM pg_hba_file_rules
      WHERE type LIKE 'host%'
        AND ('all' = ANY(user_name) OR 'unitrack_local_test' = ANY(user_name)
             OR EXISTS (SELECT 1 FROM unnest(user_name) AS u WHERE u ~ '^[+@/]'))
      ORDER BY rule_number LIMIT 1
    ) AS first_rule
    WHERE type = 'host' AND auth_method = 'reject' AND address = 'all'
      AND 'all' = ANY(database) AND 'unitrack_local_test' = ANY(user_name)
  ) OR EXISTS (SELECT 1 FROM pg_hba_file_rules WHERE error IS NOT NULL)
    OR (pg_stat_file(current_setting('hba_file'))).modification > pg_conf_load_time() THEN
    RAISE EXCEPTION 'Bootstrap TCP login must be blocked with the reviewed local HBA rule';
  END IF;
END
$$;
\endif

\if :inspect
SELECT rolname FROM pg_roles
WHERE rolname ~ '^unitrack_(users|equipment|loans)_(local|minikube_runtime)$'
ORDER BY rolname;
\else
\if :repair
-- The approved passwords never leave PowerShell. Suppress logging of the
-- client-generated verifiers on this disposable session.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;
SELECT set_config('unitrack.recovery_verifiers', convert_from(decode(:'verifiers','base64'),'UTF8'), true) AS verifier_setting \gset
\endif

DO $$
DECLARE
  service text;
  candidate text;
  candidates text[];
  approved jsonb := current_setting('unitrack.recovery_verifiers', true)::jsonb;
  valid_roles integer;
  verifier text;
BEGIN
  FOREACH service IN ARRAY ARRAY['users','equipment','loans'] LOOP
    SELECT array_agg(name) INTO candidates
    FROM (VALUES ('unitrack_' || service || '_local'),
                 ('unitrack_' || service || '_minikube_runtime')) AS supported(name)
    WHERE CASE WHEN approved IS NULL
          THEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = name)
          ELSE approved ? name END;

    IF candidates IS NULL OR (approved IS NOT NULL AND cardinality(candidates) <> 1) THEN
      RAISE EXCEPTION 'Expected a supported runtime login for %; check the disposable database and Deployment', service;
    END IF;

    FOREACH candidate IN ARRAY candidates LOOP
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = candidate) THEN
        verifier := approved ->> candidate;
        IF verifier IS NULL OR verifier !~ '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$' THEN
          RAISE EXCEPTION 'Missing approved credential for a disposable service login';
        END IF;
        EXECUTE format(
          'CREATE ROLE %I LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L IN ROLE %I',
          candidate, verifier, 'unitrack_' || service || '_service');
      END IF;

      SELECT count(*) INTO valid_roles
      FROM pg_roles AS login
      JOIN pg_auth_members AS membership ON membership.member = login.oid
      JOIN pg_roles AS parent ON parent.oid = membership.roleid
      WHERE login.rolname = candidate AND parent.rolname = 'unitrack_' || service || '_service'
        AND login.rolcanlogin AND login.rolinherit AND NOT login.rolsuper AND NOT login.rolbypassrls
        AND NOT login.rolcreatedb AND NOT login.rolcreaterole AND NOT login.rolreplication
        AND NOT membership.admin_option AND membership.inherit_option
        AND (SELECT count(*) FROM pg_auth_members WHERE member = login.oid) = 1;
      IF valid_roles <> 1 THEN
        RAISE EXCEPTION 'Missing or unexpected local service login membership';
      END IF;

      IF (service = 'loans' AND (
            has_table_privilege(candidate, 'public.profiles', 'SELECT')
            OR has_table_privilege(candidate, 'public.equipment_items', 'SELECT')
            OR NOT has_table_privilege(candidate, 'public.loans', 'SELECT')
            OR NOT has_column_privilege(candidate, 'public.loans', 'student_confirmed_at', 'INSERT')
          ))
          OR (service = 'equipment' AND has_table_privilege(candidate, 'public.loans', 'SELECT'))
          OR (service = 'users' AND has_table_privilege(candidate, 'public.reservations', 'SELECT'))
      THEN
        RAISE EXCEPTION 'Local service privilege checks failed';
      END IF;
    END LOOP;
  END LOOP;
END
$$;

SELECT set_config('unitrack.synthetic_profiles', convert_from(decode(:'mapping','base64'),'UTF8'), true) AS profile_setting \gset
\if :repair
DO $$
DECLARE
  fixture record;
  existing public.profiles%ROWTYPE;
BEGIN
  FOR fixture IN SELECT * FROM jsonb_to_recordset(current_setting('unitrack.synthetic_profiles')::jsonb)
      AS mapping(id uuid, email text, role text)
  LOOP
    SELECT * INTO existing FROM public.profiles WHERE id = fixture.id FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO auth.users(id) VALUES(fixture.id) ON CONFLICT DO NOTHING;
      INSERT INTO public.profiles(id, full_name, university_email, role, lab_id)
      VALUES(fixture.id, 'UniTrack Synthetic ' || fixture.role, fixture.email, fixture.role, 7001);
    ELSIF existing.role = fixture.role AND existing.lab_id = 7001 AND existing.is_active
          AND ((existing.id = '00000000-0000-4000-8000-000000000001'
                AND existing.university_email = 'local-assistant@lau.edu' AND fixture.role = 'lab_assistant')
            OR (existing.id = '00000000-0000-4000-8000-000000000002'
                AND existing.university_email = 'local-borrower@lau.edu' AND fixture.role = 'student'))
    THEN
      UPDATE public.profiles SET university_email = fixture.email WHERE id = fixture.id;
    END IF;
  END LOOP;
END
$$;
\endif

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(current_setting('unitrack.synthetic_profiles')::jsonb)
        AS fixture(id uuid, email text, role text)
    LEFT JOIN public.profiles AS p ON p.id = fixture.id
    WHERE p.id IS NULL OR p.university_email <> fixture.email OR p.role <> fixture.role
          OR p.lab_id <> 7001 OR NOT p.is_active
  ) THEN
    RAISE EXCEPTION 'Synthetic mapping is missing or conflicts with existing profiles';
  END IF;
END
$$;
\endif

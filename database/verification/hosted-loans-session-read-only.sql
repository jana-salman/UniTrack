-- Run in one psql process using the restricted Loans session pooler login.
-- Compare backend PID across separate transactions without advisory locks.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT pg_backend_pid() AS first_backend \gset
COMMIT;
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SELECT pg_backend_pid() = :'first_backend'::integer AS observed_same_backend,
       current_user = session_user AS login_role_unchanged,
       NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication) AS restricted_login
FROM pg_roles WHERE rolname = current_user;
ROLLBACK;

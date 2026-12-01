# UniTrack owner verification

This is a read-only check of the original hosted project. The owner executes the queries and returns the sanitized form below. The rollout and migration matrix are in the [integration runbook](hosted-supabase-kubernetes-integration.md). Each SQL link is pinned to the reviewed source revision `f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f`. All paths are under `database/verification/`. Open **Raw** on each linked GitHub file to copy the complete SQL.

## Execution order

1. Select the original UniTrack project in Supabase. Compare the project reference shown in dashboard settings and Connect to the HTTPS project origin in the [approved Web template](https://github.com/jana-salman/UniTrack/blob/bb05d421b5c801cf755b2dad91cf6069043d1762/apps/web/.env.example). Confirm that the database and Auth belong to that project. If anything differs, stop. Share only the match result.
2. Open **SQL Editor**, create a **New query**, paste one complete reviewed script, and click **Run**. Inspect and record the result grids. Repeat with a new query for each file. If the editor does not expose all grids, use an existing approved owner-side `psql -X -v ON_ERROR_STOP=1 -f <reviewed-file>` connection and keep the transaction boundaries. If a query errors, record the SQLSTATE if shown and a sanitized message. Missing objects, permission errors, and timeouts leave dependent checks unverified. Leave migrations and repairs for separate approval.
3. Run [hosted-schema-read-only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/hosted-schema-read-only.sql). Expect PostgreSQL 16 or later, Auth table present, required tables, true migration signatures, appropriate RLS, and expected Loans grant flags. A signature verifies selected effects only. Review the required objects and dependency stages in the runbook. A false result indicates a discrepancy to investigate. If baseline tables or columns are missing, skip the dependent data and account queries. Independent catalog checks may continue. Share object names and flags only when appropriate, plus migration status and any gaps.
4. Run [hosted-data-preflight-read-only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/hosted-data-preflight-read-only.sql). Expect false for duplicate open loans, overlapping confirmed reservations, mixed-lab kit components, and profiles without a lab. True indicates at least one candidate conflict. Continue independent read-only diagnostics when prerequisites are present. Share the four flags.
5. Run [hosted-record-integrity-read-only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/hosted-record-integrity-read-only.sql). Expect zero for the first eight counts. The final count identifies returned loans without return evidence for legacy review. Compare it to the known migration boundary before treating it as an error. Share the check names and counts. The duplicate-email check counts groups. The reservation-overlap preflight returns a boolean, so its affected count is unavailable.
6. Fill the private six-account template below and run [hosted-accounts-read-only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/hosted-accounts-read-only.sql). It needs `auth.users(id,email)`, the application profile fields and labs. Expect every count to be six and `all_six_match` true. The joins use the expected original UUID and compare emails without case differences. A low `profile_matches` may mean a missing profile or an email mismatch. Report a specific reason only if independently confirmed in the owner session. Review any global duplicate email findings from step 5. Share aggregate results and anonymized exception labels only. The script reports aggregates, so mark per-account detail unverified unless privately confirmed. If SQL Editor query history is visible outside authorized owners or its retention is unsuitable, use an existing approved private PostgreSQL session for this filled query.
7. Review the schema report's candidate login and Loans grant results. If the 006 isolation boundary is present, run [postflight_006_read_only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/postflight_006_read_only.sql) for role, membership, ownership, table/column, sequence and RLS checks. Compare anomalies against later handover, custody, kit and reservation changes. Optional unused login candidates and later expected grants can differ from the 006 baseline. Record genuine missing or excess access privately before sharing summaries. If investigating 003–005, use [preflight_003_005.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/preflight_003_005.sql) for a pre-003 schema or [postflight_003_005.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/postflight_003_005.sql) for a migrated schema. Their headings describe the historical boundary. Wrap each complete supplemental query with the transaction lines shown below. Catalog results alone leave actual service connection and behavior unverified.
8. Complete the separate Loans connection test below. If access is unavailable or TLS/role checks fail, record the relevant gate as unverified or failed and pause deployment approval.

For each supplementary file in step 7, place the complete downloaded SQL between these lines and run it together.

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
-- Paste one complete supplemental SELECT here.
ROLLBACK;
```

## Statement safety review

| File | Reviewed statements and outputs |
| --- | --- |
| Schema | Opens a read-only repeatable-read transaction, sets 15s statement and 2s lock timeouts and catalog search path, then rolls back. Five SELECTs report server/Auth presence, catalog signatures, table/RLS inventory, candidate role shape and Loans privilege flags. Catalog lookups and privilege predicates inspect metadata. |
| Data preflight | Same transaction settings and rollback. One SELECT with four EXISTS subqueries reads baseline relationships and conflict conditions. It returns four booleans. |
| Record integrity | Same transaction settings and rollback. One UNION ALL SELECT counts nine compatibility conditions, including legacy return evidence. |
| Accounts | Read-only transaction with 10s statement and 2s lock timeouts, catalog search path and rollback. A typed CTE uses six inputs, joins Auth and profiles by UUID and joins labs. A SELECT returns counts and a summary boolean. Its Auth reads use UUID and email only. |
| 003–005 preflight/postflight, 006 postflight | Each contains one SELECT/CTE query. The preflight inspects prerequisites and grants. The postflight reads migration definitions and expected effects. The 006 query compares role and permission metadata. PostgreSQL definition readers retrieve definitions without invoking the application functions. Use the wrapper above. |
| Loans session | psql sets stop-on-error and stores the first PID in a client variable. Two read-only transactions each set a 5s statement timeout. The first SELECT reads the backend PID and commits the empty read transaction. The second compares PID and inspects the current role's flags, then rolls back. It uses no application records or advisory locks. |

These scripts use ordinary SELECT locks subject to timeout, with no row-locking clauses. The reviewed SQL contains no application DML, DDL, migrations, sequence changes, account actions, grant changes, settings changes on the project, or reads of credential material. Local transaction settings expire at transaction end.

## Private six-account template

Use an original trusted record or owner-confirmed assignment for each expected value. Keep this filled table and the filled SQL with the owner. Share no UUIDs, emails, exact assignments, profile rows or passwords. Role values are `student`, `lab_assistant`, `professor`, and `lab_manager`. Use the integer `public.labs.id` for the expected lab and an unquoted boolean for the active flag.

| Label | Expected Auth UUID | Expected registered email | Expected role | Expected lab | Expected active |
| --- | --- | --- | --- | --- | --- |
| Account 1 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |
| Account 2 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |
| Account 3 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |
| Account 4 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |
| Account 5 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |
| Account 6 | <original UUID> | <original email> | <expected role> | <lab ID> | <true or false> |

In the downloaded accounts file, replace its single commented `UNION ALL SELECT` example with these six lines. Keep the initial `WHERE false` row and the rest of the transaction. Substitute each placeholder before running. Escape any single quote in a text value by doubling it.

```sql
    UNION ALL SELECT '<UUID_1>'::uuid, '<EMAIL_1>', '<ROLE_1>', <LAB_ID_1>, <ACTIVE_1>
    UNION ALL SELECT '<UUID_2>'::uuid, '<EMAIL_2>', '<ROLE_2>', <LAB_ID_2>, <ACTIVE_2>
    UNION ALL SELECT '<UUID_3>'::uuid, '<EMAIL_3>', '<ROLE_3>', <LAB_ID_3>, <ACTIVE_3>
    UNION ALL SELECT '<UUID_4>'::uuid, '<EMAIL_4>', '<ROLE_4>', <LAB_ID_4>, <ACTIVE_4>
    UNION ALL SELECT '<UUID_5>'::uuid, '<EMAIL_5>', '<ROLE_5>', <LAB_ID_5>, <ACTIVE_5>
    UNION ALL SELECT '<UUID_6>'::uuid, '<EMAIL_6>', '<ROLE_6>', <LAB_ID_6>, <ACTIVE_6>
```

## Separate restricted connection for Loans

[hosted-loans-session-read-only.sql](https://github.com/jana-salman/UniTrack/blob/f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f/database/verification/hosted-loans-session-read-only.sql) uses `\set`, `\gset` and a psql variable. The SQL Editor connection cannot demonstrate the runtime pooler route. From the owner's workstation, verify the original project's **Connect > Session pooler** hostname and port 5432. Use the actual approved restricted Loans login and dashboard CA. Keep the password in the owner-controlled prompt or an approved store.

```powershell
psql -X -W "host=<session-pooler-host> port=5432 dbname=postgres user=<restricted-loans-login.project-ref> sslmode=verify-full sslrootcert='<local-path-to-dashboard-ca>'" -f database/verification/hosted-loans-session-read-only.sql
```

The owner enters the password at the hidden prompt. A successful connection with `verify-full` is evidence of TLS and hostname verification on that workstation route. Expect `observed_same_backend`, `login_role_unchanged` and `restricted_login` all true. Repeat in the approved session pooler mode. Stable PID observations can happen by chance in transaction mode, so verify the dashboard mode separately. Catalog inspection and this workstation test leave Kubernetes connectivity unverified. Record Users and Equipment connections separately if independently tested with their own approved logins. Report only flags and sanitized errors.

## Sanitized results to return

```text
Project match (approved Auth origin and Connect panel): verified / failed / unverified
Schema: server version __, Auth table exists __
Missing tables/columns __; missing or invalid constraints/indexes __
Trigger/function signature failures __; RLS/policy issues __
Migration key | status (present/missing/partial/incompatible/unverified) | check ID or reason
003–005 pre/postflight gate/check_id/status __
Data preflight (true/false/unverified):
  duplicate_open_loans __; overlapping_confirmed_reservations __
  mixed_lab_kit_components __; profiles_missing_lab __
Record integrity: copy only check_name | affected; label legacy review separately
Record totals: report only if independently authorized and measured; otherwise unverified
Accounts expected 6; supplied __; distinct_ids __; auth_matches __; profile_matches __
  role_matches __; lab_matches __; active_matches __; approved_domains __; all_six_match __
  Missing or conflicting profiles __ (confirmed count / unresolved)
  Account 1–6 exceptions if privately confirmed: label | UUID/email/role/lab/active result only
Service (Users / Equipment / Loans) | group exists | restricted_role_shape | expected/missing/excess grants | RLS
  Include catalog check IDs and whether actual restricted connectivity was tested.
  Loans grant flags: reservation_status_update __; reservation_item_insert __
  loan_return_update __; loan_custody_update_denied __; reservation_insert_policy __
Loans runtime: TLS __; hostname __; dashboard mode/port __
  observed_same_backend __; login_role_unchanged __; restricted_login __
  Remaining limitations __; Kubernetes connectivity __
Summary: verified __; failed __; unverified __
  Proposed migrations / privilege changes / profile corrections / configuration review __
  Sanitized SQLSTATE or error __
```

Share only this summary through the authorized team channel. Database corrections, changes to permissions or Auth settings, live identity tests, Kubernetes provisioning, and rollout require separate approval. The actual hosted state remains pending owner results.

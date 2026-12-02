# Hosted Supabase on Minikube

This runbook prepares the original hosted Auth and PostgreSQL project for the four existing UniTrack services. Hosted acceptance is pending owner approval. The existing local synthetic deployment stays in context `minikube`, namespace `unitrack`, and uses Web port 4300. Hosted uses the same Minikube profile, namespace `unitrack-hosted`, and Web port 4301. Use a private localhost port-forward for this milestone.

## Repository findings

Web validates the Supabase session, checks the university email policy, and looks up a profile by the authenticated UUID through Users. The session and profile email must agree. Missing or inactive profiles are rejected. The service authorization continues to use the stored role and lab assignment and signed internal JWTs. Keep `mail.aub.edu,aub.edu.lb` and review the six original accounts against an owner-held baseline. Web receives no database URL. Its production cookie configuration and Supabase public build variables are unchanged.

Users, Equipment, and Loans each connect to the same database as different logins. Each pg pool allows three clients per replica, with a 5-second connection timeout and 30-second idle timeout. Readiness opens an additional short-lived connection and executes `SELECT 1`. Budget for overlapping old and new replicas during rollout. Confirm IPv4 DNS and egress to the shared pooler and HTTPS egress to Auth from the Minikube node. Cluster service DNS stays `users:3001`, `equipment:3002`, and `loans:3003` inside each namespace.

[UniTrack CI #31](https://github.com/jana-salman/UniTrack/actions/runs/46465600452) successfully published all four targets for `bb05d421b5c801cf755b2dad91cf6069043d1762`. [ci-31.json](../scripts/releases/ci-31.json) records the three backend release digests. The deployment preflight rechecks the run, approval provenance, tag-to-digest correspondence, and platform and labels. The published Web smoke-test image uses synthetic placeholders. The deployment script exports the exact release revision and builds the same `web` Docker target locally with the hosted public URL and publishable key. Docker and Minikube must be running for this step. No GHCR publish is needed for that local build.

## Owner verification before provisioning

1. In the original Supabase dashboard, compare the project reference in the Auth URL, the project Connect panel, and the approved connection usernames. Obtain the pooler hostname and database CA certificate from that project's dashboard. Confirm the Web public key is publishable or legacy `anon`. The deployment preflight checks the original hosted Auth origin in the approved source revision, verifies the HTTPS Auth settings endpoint with that key and requires the same project reference in all three database destinations.
2. With explicit owner approval, run the SQL files below in a private session. Use the SQL editor or `psql -X -v ON_ERROR_STOP=1 -f <file>` with a private connection profile. Use a password prompt or the operator's approved password store. Keep private baselines and detailed results with the owner. Avoid enabling SQL/client query logging when supplying the account baseline.
3. Run [hosted-schema-read-only.sql](../database/verification/hosted-schema-read-only.sql). It reports server version, catalog signatures, RLS, runtime role shape, and key final Loans privileges. Missing signatures identify where to investigate. Compare definitions and grants against the actual migration SQL before deciding that any migration is applied. The role-membership query expects PostgreSQL 16 or later, matching the existing isolation verification.
4. After confirming the baseline catalog, run [hosted-data-preflight-read-only.sql](../database/verification/hosted-data-preflight-read-only.sql). Resolve any true conflict with an owner-reviewed proposal. In a read-only transaction with `SET LOCAL statement_timeout = '15s'` and `SET LOCAL lock_timeout = '2s'`, run the existing [003-005 preflight](../database/verification/preflight_003_005.sql) for a pre-003 database or the [003-005 postflight](../database/verification/postflight_003_005.sql) for an upgraded database. Use [006 postflight](../database/verification/postflight_006_read_only.sql) to review ownership, grants, sequences, and role memberships. It models the 006 boundary and includes the optional documented dev/runtime login names. Reconcile differences with the selected login set and subsequent migrations, especially S2-09, 007, S2-05, and S2-01. Review unexpected extra grants even if an application path works. These checks inspect catalogs and use privilege queries. They do not exercise writes, trigger actions, sequences, or privileged application functions.
5. Copy [hosted-accounts-read-only.sql](../database/verification/hosted-accounts-read-only.sql) privately. Fill exactly six baseline rows with each original UUID, email, role, lab id, and active flag. Compare against the original baseline, not values copied from the database being tested. The result contains counts and a boolean gate. Review exceptions individually in the owner session. Do not re-create accounts or auto-fix roles, lab assignments, or profiles.
6. For each selected runtime login, confirm it has only its matching service-group role and no privileged role flags or ownership. Confirm application privileges and RLS together. Loans requires `unitrack_loans_runtime` so the observed session applies to the deployed login. For Users and Equipment use the owner-approved runtime or dev login, with distinct credentials across the three services. An administrator or Supabase API service key is unsuitable.
7. Users and Equipment use the shared transaction pooler on 6543. Loans uses the shared session pooler on 5432 because its return Saga holds a session advisory lock across transactions. Run the supplied session probe under the restricted Loans login. Confirm both the Connect panel mode and repeated observations across transactions in one psql session, including under normal connection activity. A stable PID alone does not certify affinity. The read-only probe acquires no advisory locks. [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)

After confirming the baseline catalog, run [hosted-record-integrity-read-only.sql](../database/verification/hosted-record-integrity-read-only.sql) to count invalid roles and reservation windows, duplicate normalized profile emails, missing references, inconsistent loan links or timestamps, and missing return evidence. The last count is a legacy review item. Earlier returns can legitimately lack the evidence required for new returns. Share aggregate results with the team. Keep affected records in the private owner session.

For a preconfigured, authorized libpq service profile, the exact preflight sequence from the repository root is:

```powershell
psql -X -v ON_ERROR_STOP=1 'service=unitrack_hosted_readonly' -f database/verification/hosted-schema-read-only.sql
# Continue after checking the schema output for the required tables and columns.
psql -X -v ON_ERROR_STOP=1 'service=unitrack_hosted_readonly' -f database/verification/hosted-data-preflight-read-only.sql
psql -X -v ON_ERROR_STOP=1 'service=unitrack_hosted_readonly' -f database/verification/hosted-record-integrity-read-only.sql
```

The service name is a placeholder for an existing approved connection profile. JS can instead run the same scripts in the original project's SQL Editor. Execute the private six-account query only in an already-authorized session with access to the necessary Auth and profile columns. If those privileges are unavailable, use the owner-run option. Keep the pre-edit account baseline with JS.

Windows can use the existing `postgres:17` Docker image when native psql is unavailable. The helper retrieves the reviewed SQL from `f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f`, derives the project reference from the pinned owner-guide revision, and uses the Loans runtime login on port 5432 with hostname verification. Mount the approved dashboard CA read-only and enter the runtime password at the hidden psql prompt.

```powershell
./scripts/verify-hosted-loans-session.ps1 -PoolerHost '<approved-dashboard-pooler-host>' -CaCertificatePath '<approved-dashboard-ca-path>'
```

Keep the CA and runtime password in their approved locations outside Git. Repeat the probe across separate psql sessions during normal connection activity. Record only the three booleans and the verified dashboard connection mode. Only then confirm Loans session affinity. A missing CA or runtime credential blocks this check.

Node uses the dashboard CA mounted in the hosted backend Pods and each database URL must request `sslmode=verify-full`. Verify Kubernetes DNS, certificate chains and names, and restricted database logins using the readiness probes. Stop on TLS or connection failures. If the project owner requires pooler-to-database SSL enforcement, review the project setting and downtime separately before any change. [Supabase TLS guidance](https://supabase.com/docs/guides/platform/ssl-enforcement)

### Hosted compatibility and migration order

The owner verified the original project on PostgreSQL 17.11. At that point 16 of 31 catalog signatures were present, 10 existing tables had primary keys and RLS, the C430PRJCT-41 signatures were present, and the 003-005 and 006 postflight gates passed. All six restricted login shapes passed. The four data-conflict flags were false and the nine integrity counts were zero. The owner verified that all six profiles matched existing Auth accounts, were active, used approved AUB domains, and belonged to Lab 1. The observed roles are three students, one professor, one lab manager, and one lab assistant. The independent comparison against the owner-held original baseline is still partial.

The Loans checks at the 006 boundary reported `false` for reservation status UPDATE, reservation item INSERT, custody UPDATE denial, and the reservation INSERT policy, and `true` for return UPDATE. The local baseline reproduced those results. S2-01 grants the reservation rights and installs the confirmed-only policy. Migration 007 narrows Loans UPDATE to its return columns. All five flags should be true after the remaining chain. Do not replay 002, C430PRJCT-41, or 003-006 from these results.

Review the exact existing definitions before applying any candidate migration. The current evidence identifies the following six files, in dependency order.

| Order | Candidate migration | Compatibility to confirm |
| --- | --- | --- |
| 1 | `S2-02_no_double_booking.sql` | Check for the intended GiST exclusion under any name and for same-item confirmed overlaps. The script adds a named constraint unconditionally. |
| 2 | `C430PRJCT-40_S2-09_handover_confirmation.sql` | Check existing confirmation column types and nullability, the staff verification foreign key, JSONB handover operation, and any pair constraint or trigger. An existing column makes `ADD COLUMN IF NOT EXISTS` skip its definition. |
| 3 | `007_custody_record_protection.sql` | Review any existing custody or return triggers and the current grant matrix. Preserve legacy returned loans without inventing missing evidence. |
| 4 | `S2-05_kit_management.sql` | Reuse `kits`, `kit_components`, and `reservations`. Check the old component-name constraint definition, indexes, triggers, and the five supplemental backfill checks. Create the missing `reservation_resources` table and confirm its scoped ACLs. If it appears before the approved change, review its definition and contents before proceeding. |
| 5 | `S2-01_reservation_permissions.sql` | Apply after all of the preceding stages. Confirm Loans reservation INSERT and status UPDATE are column-scoped and the INSERT policy allows confirmed rows. |
| 6 | `S2-01_reservation_status_protection.sql` | Verify permitted transitions and that fulfillment requires a matching handover and loan record. |

Run [hosted-s2-05-preflight-read-only.sql](../database/verification/hosted-s2-05-preflight-read-only.sql) at the verified baseline. Any nonzero count requires owner review. It projects the rows S2-05 will backfill, including active tracked kit components. Two bookings can overlap on a resource even when their reserved item IDs differ. Adjacent booking windows are allowed.

In isolated PostgreSQL, the original S2-05 inherited direct browser-role privileges on `reservation_resources` under broad default grants. The proposed correction revokes those privileges for `PUBLIC`, `anon`, and `authenticated` in the same transaction that creates and enables RLS on the table. It preserves the service-group grants. Existing environments that already applied S2-05 should inspect the ACL independently and use an owner-reviewed ACL-only correction where needed. Do not replay S2-05 to repair an existing table.

No hosted migration should run until the owner approves the exact scripts, verifies the supplemental data and catalog checks, and agrees on backup and recovery. A catalog signature alone does not verify an object's definition. Rehearse with representative isolated data and review lock duration because validation, index creation, and backfills can block writes. Confirm compatibility with the currently deployed Vercel code and its access paths before changing the shared database. Run final catalog, grant, RLS, data-integrity and account comparisons after any approved changes.

## Hosted change window

The hosted read-only recheck confirmed the 003-005 and 006 gates, 16 of 31 signatures, four false conflict flags, and nine zero integrity counts. The supplemental S2-05 preflight returned five zero counts. The existing kit component constraint is `UNIQUE (kit_item_id, component_name)`. The reviewed replacement columns, named indexes, triggers, functions and policies are absent. `btree_gist` is available and S2-02 will install it. The current application has nine kits, 45 components and one reservation. Recheck immediately before the change window because the hosted data can change.

The read-only account recheck confirmed all six hosted Auth rows have matching approved active profiles in Lab 1. The aggregates match the six expected role counts. A privately retained original identity baseline is still required to prove that the same six UUIDs, emails, roles, labs and active states were preserved. A pre-change snapshot may be used to detect cutover drift. It cannot prove historical identity.

### Backup and recovery approval

1. Confirm a usable recovery point in Database Backups, with its UTC timestamp, restore target, expected downtime and acceptable data loss. The read-only backup API check returned no listed backup or physical restore timestamp, with PITR disabled. If the owner cannot identify a usable managed recovery point, obtain approval for an encrypted logical export and validate an isolated restore before scheduling the change. [Supabase backups](https://supabase.com/docs/guides/platform/backups)
2. For an approved logical export, use PostgreSQL 17 `pg_dump` against the dashboard-approved session pooler on port 5432 or the direct host, with `verify-full` and the approved CA. Use a separate authorized backup connection. Mount a private, encrypted destination outside Git and restrict access before the first write. Use an unused filename and record its SHA-256, the database version, the start/end UTC times and the reviewed Git revision. Use a hidden password prompt. The archive may contain Auth identity data and password verifiers. Capture the custom role and membership definitions separately without database login passwords, and retain the operator's existing runtime credential references in the approved secret store.
3. Inspect the archive with `pg_restore --list` privately. Validate the restore procedure in an isolated Supabase environment with outbound integrations disabled and with explicit approval to handle the copied data. Verify Auth users and identities, application data, sequences, trigger and constraint definitions, RLS, and service grants. Use the Supabase-supported restore procedure for managed schemas. A generic PostgreSQL archive restore into the original Supabase project is unsafe. Check separate Storage recovery if relevant. [Supabase restore guidance](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
4. If the archive omits required objects or the drill fails, stop before DDL. Agree on a managed recovery point or revise the backup procedure. Supabase documents that restoring a daily backup can require reestablishing custom role passwords. Any credential change requires its own approval.

Example for the approved logical backup, after review of the export scope and selected route. The archive starts inside the approved encrypted directory.

```powershell
$ca = '<approved-dashboard-ca-path>'
$backupDir = '<new-private-encrypted-backup-directory>'
$pooler = '<original-dashboard-session-pooler-host>'
$backupUser = '<approved-backup-owner-login-for-this-project>'
$archive = 'pre-unitrack-cutover.dump'
if (Test-Path -LiteralPath (Join-Path $backupDir $archive)) { throw 'Backup path already exists.' }
docker --context desktop-linux run --rm --pull=never -it --entrypoint pg_dump `
    --mount "type=bind,source=$ca,target=/root.crt,readonly" `
    --mount "type=bind,source=$backupDir,target=/backup" `
    --env PGSSLMODE=verify-full --env PGSSLROOTCERT=/root.crt --env PGCONNECT_TIMEOUT=10 `
    postgres:17 -W -h $pooler -p 5432 -U $backupUser -d postgres `
    --format=custom --lock-wait-timeout=5s --file "/backup/$archive"
if ($LASTEXITCODE) { throw 'Backup failed. Stop before any hosted DDL.' }
```

### Execution after separate DDL approval

Pin the approved PR commit and record the SHA-256 of the six exact migration files. Use the agreed write window across all clients sharing this database, including the deployed application. Confirm the currently deployed release can operate against the final schema and tighter grants. Just before opening the first migration, confirm the recovery point is usable, verify the project identifier, compare the current identity aggregates to the private baseline, and rerun the catalog and data preflight checks. An unexpected object, privilege, row count or conflict requires review.

Use a verified hosted owner connection with the approved CA, `verify-full` and stop-on-error. Each file contains its own transaction. Apply and record one file at a time. Use a 3-second lock timeout and a 90-second statement timeout for each session. If a timeout occurs, assess the blocker and review any larger window before retrying.

```powershell
# Set $migrationFile to the exact next reviewed filename from the table above.
$database = (Resolve-Path -LiteralPath database).Path
docker --context desktop-linux run --rm --pull=never -it --entrypoint psql `
    --mount "type=bind,source=$ca,target=/root.crt,readonly" `
    --mount "type=bind,source=$database,target=/database,readonly" `
    --env PGSSLMODE=verify-full --env PGSSLROOTCERT=/root.crt --env PGCONNECT_TIMEOUT=10 `
    postgres:17 -X -W -v ON_ERROR_STOP=1 -h $pooler -p 5432 -U $migrationOwner -d postgres `
    -c "SET lock_timeout = '3s'; SET statement_timeout = '90s';" `
    -f "/database/migrations/$migrationFile"
if ($LASTEXITCODE) { throw 'Migration failed. Stop and identify the last committed stage.' }
```

Between stages, use `hosted-schema-read-only.sql` plus the relevant catalog definitions and privilege queries. Expected signature totals after each stage are **17, 23, 26, 30, 30, and 31**. The fifth stage is a grants and policy change. Its gate is all five Loans privilege flags true. After stage six, also verify 11 RLS-enabled tables, no direct access to reservation resources for browser roles, expected service grants and denials, data integrity, and six-account preservation against the approved baseline. The 006 grant matrix describes the starting boundary. The disposable-only mutation tests are for the rehearsal.

On failure, stop the current client and verify transaction outcome in a new read-only session. A failed stage should roll back its own transaction. Earlier committed stages remain installed. Record the last verified stage and keep hosted workloads stopped. Prefer an owner-approved, rehearsed forward correction if committed changes need repair. Avoid down migrations that remove reservation or custody evidence. If recovery requires a restore, get explicit approval for the selected point, destination, downtime and any data loss. First validate the recovery into a separate target if supported, including the six identities, Auth access, original records, and grants, before considering in-place recovery. Keep the worktree, logs and artifacts free of private records.

## Hosted namespace and Secret provisioning

Wait for the final hosted database gates and the Loans runtime session probe before Kubernetes provisioning. A TLS-only probe verified the dashboard CA and hostname on port 5432. Read-only `psql` connections on 6543 confirmed that the existing Users and Equipment development logins retain their own allowed access and cross-service denial. The owner must separately authorize Kubernetes changes, including creating the namespace and its Secret objects. Confirm the current context is `minikube` and that it refers to the local profile before running the commands. The source hosted overlay renders with zero replicas and unverified affinity. Use the authorized preparation output for the first rollout.

```powershell
kubectl config current-context
kubectl --context=minikube create namespace unitrack-hosted
kubectl --context=minikube -n unitrack-hosted create configmap unitrack-hosted-db-ca --from-file='root.crt=<path-to-dashboard-ca-certificate>'
```

Use the approved secret store or the following PowerShell function for one-time creation. It sends the manifest over stdin and refuses to replace an existing Secret. Keep the URL password percent-encoded and provide each value at the hidden prompt. URI format for each service is `postgresql://unitrack_<service>_runtime.<project-ref>:<encoded-password>@<pooler-host>:<port>/postgres?sslmode=verify-full`. Use 6543 for Users/Equipment and 5432 for Loans.

```powershell
function New-HostedUniTrackSecret([string]$Name, [string]$Key) {
    $entry = Read-Host "Enter $Name value from approved secret store" -AsSecureString
    try {
        $payload = @{
            apiVersion = 'v1'; kind = 'Secret'; type = 'Opaque'
            metadata = @{ name = $Name; namespace = 'unitrack-hosted' }
            stringData = @{ $Key = [Net.NetworkCredential]::new('', $entry).Password }
        } | ConvertTo-Json -Depth 4 -Compress
        $payload | kubectl --context=minikube -n unitrack-hosted create -f - 2>$null
        if ($LASTEXITCODE -ne 0) { throw "Creation failed for $Name. Check rights or whether it exists." }
    } finally {
        Remove-Variable payload -ErrorAction SilentlyContinue
        $entry.Dispose()
    }
}
foreach ($service in 'users', 'equipment', 'loans') {
    New-HostedUniTrackSecret "unitrack-$service-db" DATABASE_URL
}
New-HostedUniTrackSecret unitrack-internal-auth INTERNAL_JWT_SECRET
```

Use an independently generated high-entropy JWT secret (at least 32 bytes) shared by the four hosted Pods only. Restrict Kubernetes RBAC for Secret reads to the owner/operator. The deployment preflight reads the three hosted database Secret entries and JWT Secret length into memory and reports only fixed diagnostics. Its permission to read these Secrets must be authorized. Do not use `kubectl get secret -o yaml`, pass values via flags, or store manifests with Secret values.

## Dry run, prepare, and deploy

For teammate startup, updates, and shutdown, use the [hosted startup guide](hosted-startup.md). The manual workflow below uses the same release record and remains available for troubleshooting and review.

Offline checks can run without hosted access:

```powershell
kubectl kustomize k8s/overlays/hosted-supabase
kubectl kustomize k8s/overlays/minikube
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-deploy-minikube.ps1
```

After owner checks and hosted namespace/Secret provisioning, use the hosted dry run. It reads namespace state and Secret metadata/values privately, validates the Auth public key with a bounded HTTPS request to the approved project, and uses server-side dry run. It does not deploy workloads, prepare images, or change the database.

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'https://<approved-project-ref>.supabase.co'
$env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = '<approved-public-key>'
$hosted = @{
    Environment = 'Hosted'
    HostedProjectRef = '<approved-project-ref>'
    HostedPoolerHost = '<approved-shared-pooler-host>'
    ConfirmHostedPrerequisites = $true
    ReleasePath = 'scripts/releases/sprint3-final.json'
}
./scripts/deploy-minikube.ps1 @hosted -HostedBootstrap
```

After approval for image preparation, run `./scripts/deploy-minikube.ps1 @hosted -HostedBootstrap -Apply` and type `PREPARE minikube/unitrack-hosted`. This loads approved backend images and the matching hosted Web build into Minikube and saves Secret-free manifests. It requires an empty hosted namespace of Deployments. Verify `deployment.json` shows `prepared`, and then obtain separate approval for first workload creation. The following creates the independently reviewed dependencies and starts each service in order. Create refuses to replace an existing object and the loop stops on the first failed rollout. If the first installation is interrupted, inspect the hosted namespace before resuming. The backend readiness checks use their scoped connections to execute a read-only query.

```powershell
$release = '<prepared-report-directory>'
$kube = @('--context=minikube','--namespace=unitrack-hosted')
kubectl @kube create --validate=strict -f (Join-Path $release 'dependencies.yaml')
if ($LASTEXITCODE) { throw 'Dependencies failed.' }
foreach ($service in 'users','equipment','loans','web') {
    kubectl @kube create --validate=strict -f (Join-Path $release "$service.yaml")
    if ($LASTEXITCODE) { throw "Apply failed for $service." }
    kubectl @kube rollout status "deployment/$service" --timeout=120s
    if ($LASTEXITCODE) { throw "Rollout failed for $service." }
}
kubectl @kube get deployment,pod,service
kubectl @kube port-forward --address 127.0.0.1 service/web 4301:3000
```

Use `http://localhost:4301` for browser acceptance and `curl.exe --fail http://localhost:4301/health` for the Web process check. Check backend process health in each Pod or via an operator port-forward and verify application routing through the gateway. The hosted Auth dashboard's redirect allowlist and project policies should be reviewed. If the actual login path requires a new redirect URL or origin, have the owner authorize that exact addition separately. Test production cookies and refresh using the chosen localhost origin.

For subsequent hosted releases, omit `-HostedBootstrap`. Run the default dry run then request approval for `-Apply` and type `DEPLOY minikube/unitrack-hosted`. The script will reject drift beyond the image, verify rollback images, and use the existing Users, Equipment, Loans, Web rollout order and previous-image recovery checks. Keep the retained overlay and reports and verify readiness and health after rollback. For a first-install failure, stop before the next workload and capture the failed Deployment, Pod events, and image identity. With approval, scale only the new hosted Deployments to zero to stop their database connections. Preserve the namespace, Secrets, CA, and deployment report for diagnosis. A later application rollback changes images only. Use the separate recovery plan for database issues. Local fallback uses the unchanged local namespace, local Auth/DB configuration, and default `-Environment Local`.

## Acceptance and approval

- The owner runs hosted database verification and confirms approved endpoints, TLS, roles, grants, and all six private account mappings. Share only results and blockers. Database DDL/DML, credential or role updates, identity changes, backups/exports, and dashboard changes each require owner authorization.
- After authorized deployment, account owners test original login, invalid login, correct dashboard, session refresh and logout. Verify UUID/profile match, correct role and lab, active state, direct route/API denial, and cross-lab enforcement.
- Check the existing catalogue, categories, kits/components, equipment history and original borrowing records using existing authorized read paths. Confirm all four Pods Ready, gateway routing and scoped database connectivity. Keep PostgreSQL and Auth data out of logs.
- Rehearse availability, overlap rejection, reservation, handover, custody evidence, return, status updates, category/equipment management, and rollback using isolated synthetic records. Hosted writes require approval, named test records and a cleanup or retention plan. Keep the synthetic environment available through the demonstration.
- Preparing the hosted images mutates the Minikube image store. Provisioning objects, applying manifests, and changing Secret values mutate Kubernetes. Read-only verification, offline rendering and server dry runs are different operations. None of these commands publishes to GHCR. Any future publish uses the existing exact-SHA approval and manual CI dispatch.

# UniTrack hosted Supabase and Minikube handover

[PR #41](https://github.com/jana-salman/UniTrack/pull/41) is a draft from `feature/hosted-supabase-kubernetes-integration` to `main`. The [cutover runbook](hosted-supabase-kubernetes-integration.md) is the operational procedure. Use this handover to locate the last verified checkpoint and the next authorized step.

The source hosted overlay stays at zero replicas with Loans session affinity unverified. No hosted migration, password reset, backup export, Auth change, or hosted deployment has been performed in this cutover. Keep the existing local deployment in `minikube/unitrack` available for isolated tests.

## Start from the PR in a separate checkout

From an existing clone, fetch the PR and create a detached worktree at its current tip. Give the worktree a new path, and record the exact SHA used for verification. At cutover, use the SHA explicitly approved by the project owner.

```powershell
git status --short --branch
git fetch origin refs/pull/41/head
if ($LASTEXITCODE) { throw 'PR fetch failed.' }
$revision = (git rev-parse FETCH_HEAD).Trim()
$checkout = Join-Path ([IO.Path]::GetTempPath()) ("unitrack-pr41-" + [guid]::NewGuid())
git worktree add --detach $checkout $revision
if ($LASTEXITCODE) { throw 'Isolated checkout failed.' }
Set-Location -LiteralPath $checkout
git rev-parse HEAD
```

Keep credentials, private baselines, certificates, and database exports outside the checkout. Use an approved secret store or a hidden local password prompt. Share sanitized results.

## Completed verification and current boundary

| Area | Result |
| --- | --- |
| Original hosted project | Web Auth settings returned HTTP 200 with the existing public client configuration. PostgreSQL reported 17.11. |
| Hosted schema | 16 of 31 catalog signatures are present. The 002-005 and C430PRJCT-41 signatures are present. The 10 existing application tables have primary keys, RLS, and `postgres` ownership. `reservation_resources` is absent. The 003-005 and 006 postflight gates passed. |
| Existing partial structures | `kits`, `kit_components`, and `reservations` already exist. The old component-name constraint is `UNIQUE (kit_item_id, component_name)`. The candidate overlap constraints, migration columns, reviewed trigger/function/policy names, and new indexes were absent. `btree_gist` is available to install. |
| Hosted data | Four conflict flags were false, nine integrity counts were zero, and all five S2-05 preflight counts were zero. The supplemental check covers overlaps on tracked kit resources even when reservations refer to different items. |
| Restricted access | All six dev/runtime roles passed the catalog checks. The existing Users and Equipment development logins passed restricted read-only probes on the transaction pooler at port 6543 with `verify-full`. |
| Loans privileges at 006 | Reservation status UPDATE, reservation item INSERT, custody UPDATE denial, and the confirmed-only INSERT policy are false. Return UPDATE is true. S2-01 provides the reservation grants and policy. Migration 007 restricts custody updates. |
| Loans TLS and affinity | The approved CA and hostname on port 5432 passed a TLS-only probe. The reviewed SQL passed with a disposable restricted runtime login. The original hosted Loans runtime login and session affinity still need verification. |
| Accounts | All six current Auth accounts match active application profiles in Lab 1 under an approved AUB domain. Roles are three Students, one Professor, one Lab Manager, and one Lab Assistant. Historical verification against the original private baseline is **partial**. |
| Recovery | The backup API listed no usable restore point and PITR was disabled. PostgreSQL 17 archive creation and restore passed on synthetic data. An approved hosted recovery point or validated recovery from an approved copy is still needed. |
| Local implementation | Disposable PostgreSQL completed the chain with 31 of 31 signatures, all five final Loans flags, and the legacy kit resource backfill verified. All 1,030 workspace tests passed, including 50 PostgreSQL integration tests. Node 24.22.3 lint, type checks, and all four production builds passed. All 56 Minikube automation tests passed. The hosted Kustomize render kept four zero-replica workloads. |

The S2-05 migration revokes inherited browser-role privileges on the new table while preserving RLS and the Loans service grants. The deployment preflight requires the actual Loans runtime login. The handover precision test now uses one reference timestamp for its fixture. Neither the old Loans permission flags nor the development login evidence provides post-migration or session-affinity evidence.

## Next task and required input

Obtain an approved secret-store reference for the existing `unitrack_loans_runtime` credential for the original project. The saved local Loans configuration uses the development login. The deployment requires the runtime login. Use the project owner's verified dashboard session-pooler hostname and the approved CA on the operator's machine. The CA was downloaded as `prod-ca-2021.crt` on the original verification machine.

With Docker Desktop in `desktop-linux` and PostgreSQL 17 available locally, run:

```powershell
$pooler = '<original-dashboard-session-pooler-host>'
$ca = '<absolute-path-to-approved-dashboard-ca>'
docker --context desktop-linux image inspect postgres:17 --format '{{.Id}}'
./scripts/verify-hosted-loans-session.ps1 -PoolerHost $pooler -CaCertificatePath $ca
```

The script reads the exact reviewed SQL from revision `f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f`, fixes the database route to `5432`, uses `verify-full`, and prompts for the runtime password. Expect `observed_same_backend`, `login_role_unchanged`, and `restricted_login` all true. Repeat across separate client connections during normal pooler activity and confirm **Session pooler** in the original project's Connect panel. The query makes two read-only transactions in one client session. The stable backend result supplements the pooler-mode check. Only then acknowledge Loans session affinity for deployment. [Reviewed SQL](../database/verification/hosted-loans-session-read-only.sql)

## Hosted migration order

| Step | File | Expected catalog signatures after commit |
| --- | --- | --- |
| 1 | [S2-02_no_double_booking.sql](../database/migrations/S2-02_no_double_booking.sql) | 17 |
| 2 | [C430PRJCT-40_S2-09_handover_confirmation.sql](../database/migrations/C430PRJCT-40_S2-09_handover_confirmation.sql) | 23 |
| 3 | [007_custody_record_protection.sql](../database/migrations/007_custody_record_protection.sql) | 26 |
| 4 | [S2-05_kit_management.sql](../database/migrations/S2-05_kit_management.sql) | 30 |
| 5 | [S2-01_reservation_permissions.sql](../database/migrations/S2-01_reservation_permissions.sql) | 30 and all five final Loans flags true |
| 6 | [S2-01_reservation_status_protection.sql](../database/migrations/S2-01_reservation_status_protection.sql) | 31 |

Avoid replaying the confirmed baseline. Before the approved window, rerun the time-sensitive checks against the original project and compare them to the checkpoint above. The [owner verification guide](hosted-supabase-owner-verification.md) describes the read-only evidence. If using Docker on Windows, an owner-approved read-only PostgreSQL connection can run the checked-in queries in one client session:

```powershell
$readOnlyUser = '<approved-read-only-catalog-login>'
$checks = (Resolve-Path -LiteralPath database/verification).Path
docker --context desktop-linux run --rm --pull=never -it --entrypoint psql `
    --mount "type=bind,source=$ca,target=/root.crt,readonly" `
    --mount "type=bind,source=$checks,target=/checks,readonly" `
    --env PGSSLMODE=verify-full --env PGSSLROOTCERT=/root.crt --env PGCONNECT_TIMEOUT=10 `
    postgres:17 -X -W -v ON_ERROR_STOP=1 -h $pooler -p 5432 -U $readOnlyUser -d postgres `
    -c "SET default_transaction_read_only = on; SET statement_timeout = '15s'; SET lock_timeout = '2s';" `
    -f /checks/hosted-schema-read-only.sql `
    -f /checks/hosted-data-preflight-read-only.sql `
    -f /checks/hosted-record-integrity-read-only.sql `
    -f /checks/hosted-s2-05-preflight-read-only.sql `
    -f /checks/postflight_003_005.sql `
    -f /checks/postflight_006_read_only.sql
if ($LASTEXITCODE) { throw 'Read-only preflight failed.' }
```

Use the 006 postflight only against the starting grant matrix. After later grants intentionally change, use the stage gates in the runbook. Run the historical-account comparison only with the original private baseline in the owner session, using [hosted-accounts-read-only.sql](../database/verification/hosted-accounts-read-only.sql). The current aggregate check is completed and should not be confused with historical comparison.

## Backup, change window, and recovery

1. Get approval for a usable managed recovery point or for the encrypted logical export and isolated restore procedure in the [backup runbook](hosted-supabase-kubernetes-integration.md#backup-and-recovery-approval). Verify the original project, the selected restore target, and retention. Confirm that Auth users, identities, application data, and service rights can be recovered. Record UTC timing, backup hash, expected downtime, and acceptable data loss privately.
2. Obtain separate approval for the exact SQL files, their hashes, and the hosted migration window. Confirm the actively deployed application is compatible with the final grants and schema. Coordinate the write window across clients. Run the [approved migration procedure](hosted-supabase-kubernetes-integration.md#execution-after-separate-ddl-approval) using the reviewed files one at a time. Stop between files to verify the expected stage. The command uses hostname-verified TLS and bounded lock and statement timeouts.
3. If a migration fails, determine the last committed stage in a new read-only session. Keep hosted workloads stopped. A failed transaction rolls back its own stage while earlier commits remain. Review a rehearsed forward correction first. Restore only after explicit approval of the point, destination, downtime, and potential data loss.

## First hosted Kubernetes rollout

Use context `minikube`, namespace `unitrack-hosted`, and public Web origin `http://localhost:4301`. Keep port 4300 and namespace `unitrack` for the existing isolated deployment. The [hosted overlay](../k8s/overlays/hosted-supabase/kustomization.yaml) is fail-closed before preparation. The [pinned release](../scripts/releases/ci-31.json) supplies verified backend image digests. The hosted Web build uses only the original public Auth URL and publishable key.

1. After final schema checks and the Loans probe pass, obtain approval to create the hosted namespace, CA ConfigMap, and the three scoped database Secrets plus a separate internal JWT Secret. Use the [provisioning commands](hosted-supabase-kubernetes-integration.md#hosted-namespace-and-secret-provisioning). Users and Equipment use `6543`. Loans uses `5432`. Every database URI uses `verify-full`.
2. Run the hosted bootstrap dry run from the [deployment runbook](hosted-supabase-kubernetes-integration.md#dry-run-prepare-and-deploy). Pass the approved values through `$hosted` as shown there. Compare the project, context, namespace, image provenance, and readiness configuration.
3. Obtain separate approval for image preparation. Run `./scripts/deploy-minikube.ps1 @hosted -HostedBootstrap -Apply` and use the exact `PREPARE minikube/unitrack-hosted` confirmation. This step loads the pinned images and saves manifests. Review `deployment.json` and the rendered manifest set.
4. Obtain explicit approval for workload creation. Apply the runbook's create-only manifests for dependencies, then Users, Equipment, Loans, and Web. Require each rollout to pass before starting the next. On first-install failure, stop the sequence. With approval, scale only the new hosted Deployments to zero. Later image rollouts use the same automation's verified rollback.

## End-to-end acceptance

After approved workload creation, check the four Deployments, record their image identities and restart counts, and verify backend readiness and internal routing. The backend readiness check opens a scoped database connection and reads `SELECT 1`. Application `/health` checks the process. Use separate access controls and workflow tests to verify the behavior.

```powershell
$kube = @('--context=minikube','--namespace=unitrack-hosted')
kubectl @kube get deploy,pods,svc -o wide
foreach ($name in 'users','equipment','loans','web') {
    kubectl @kube rollout status "deployment/$name" --timeout=120s
    if ($LASTEXITCODE) { throw "Rollout failed for $name." }
}
kubectl @kube port-forward --address 127.0.0.1 service/web 4301:3000
```

In a second terminal, run `curl.exe --fail http://localhost:4301/health`. Let authorized account owners test sign-in, role-specific dashboard access, refresh, logout, and denial of direct unauthorized routes. Verify catalogue, kits, and reservation reads without including private records in the report. Keep hosted write tests behind separate approval for a named test item, authorized accounts, and a cleanup or retention plan. For the approved workflow, verify Student reservation, Lab Assistant handover, return, kit resource status, equipment state history, and custody evidence. Record aggregate outcomes and compare the local isolated service health before and after the hosted test.

## Approvals still required

- Access to the existing Loans runtime secret, with any credential reset or role change separately authorized.
- A usable recovery point, or authorization to export hosted data and rehearse its restore with the approved privacy controls.
- The exact hosted migration files and change window, and any restore or further repair if a stage fails.
- Namespace, ConfigMap and Secret provisioning, image preparation, and first hosted workload creation.
- Hosted write tests and any Auth or Vercel changes.
- Merging PR #41. Keep historical account verification marked partial until the owner can compare the original private baseline.

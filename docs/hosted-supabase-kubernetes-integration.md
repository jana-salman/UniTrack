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
6. For each selected runtime login, confirm it has only its matching service-group role and no privileged role flags or ownership. Confirm application privileges and RLS together. The approved role names are `unitrack_<service>_runtime` or `unitrack_<service>_dev`. Use the owner-approved selection, with distinct credentials across the three services. An administrator or Supabase API service key is unsuitable.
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

Example for the owner to run from the repository root, using the dashboard CA and a password prompt:

```powershell
$env:PGHOST = '<shared-pooler-host>'
$env:PGPORT = '5432'
$env:PGDATABASE = 'postgres'
$env:PGUSER = 'unitrack_loans_runtime.<approved-project-ref>'
$env:PGSSLMODE = 'verify-full'
$env:PGSSLROOTCERT = '<path-to-dashboard-ca-certificate>'
psql -X -W -v ON_ERROR_STOP=1 -f database/verification/hosted-loans-session-read-only.sql
Remove-Item Env:PGHOST, Env:PGPORT, Env:PGDATABASE, Env:PGUSER, Env:PGSSLMODE, Env:PGSSLROOTCERT
```

Node uses the dashboard CA mounted in the hosted backend Pods and each database URL must request `sslmode=verify-full`. Verify Kubernetes DNS, certificate chains and names, and restricted database logins using the readiness probes. Stop on TLS or connection failures. If the project owner requires pooler-to-database SSL enforcement, review the project setting and downtime separately before any change. [Supabase TLS guidance](https://supabase.com/docs/guides/platform/ssl-enforcement)

### Migration review matrix

Hosted state is **unverified** for every row. Use the table as a review sequence, never as instructions to replay all migrations. The disposable baseline represents parts of 002 onward and runs C430PRJCT-41 before 003. Apply a specific missing migration only after owner approval, compatibility testing with representative isolated data, and an agreed backup and recovery procedure. Schema changes, backfills, and validations can hold locks.

| Stage | Verify and review |
| --- | --- |
| 002 model expansion | Lab/profile/item relationships and non-null constraints, history triggers, and open-loan uniqueness. Assess legacy rows without a valid lab and duplicate open loans. This migration has DML and needs an owner-approved data mapping. |
| C430PRJCT-41 request key | Nullable history request key and valid partial unique index before 003. Check duplicate populated keys before building the index. |
| 003 fingerprint | Check history fingerprint column after request key. Run existing preflight/postflight checks before approving any DDL. |
| 004 return operation | Check Loans JSONB operation column before custody protection. Review legacy returned rows and any existing stored operation state. |
| 005 equipment guard | Check ownership key and both status-owner triggers after 003 and 004. Verify consistency between status and history. |
| 006 isolation | Check service group ownership, restricted login inheritance, table/column and sequence privileges, and RLS. Confirm existing grants and Vercel client compatibility before any change. |
| S2-02 overlap | Check confirmed reservation exclusion and required GiST support. Existing overlaps can block constraint creation. |
| C430PRJCT-40 / S2-09 | After S2-02 and 006, check handover operation and confirmation fields, verification pair, immutable confirmation trigger, and scoped insert/update grants. |
| 007 custody | After 004, 006, and S2-09, check immutable condition records, loan-update guard, deferred return completion trigger, and narrowed return privileges. Validate with representative legacy returned rows. |
| S2-05 kits | Check kit lab triggers, active tracked-component uniqueness, reservation resource backfill, synchronization, and exclusion. Review cross-lab records, duplicate active tracked components, and resource overlaps before DDL. |
| S2-01 reservation permissions | After 006, S2-02, S2-09, 007 and S2-05, check the final scoped column grants and confirmed-only insert policy. |
| S2-01 status protection | After the reservation grants, check the transition guard and its cancellation/handover behavior in an isolated database. |

The SQL catalog and data probes are bounded compatibility indicators. Review the definitions and final ACLs for any migration proposal. The hosted database may require no changes. Migration files, the checked-in schema, the local seed, and disposable recovery scripts are for review or isolated tests. Never use them to initialize or recover the hosted database.

## Hosted namespace and Secret provisioning

The owner must separately authorize Kubernetes changes, including creating the namespace and its Secret objects. Confirm the current context is `minikube` and that it refers to the local profile before running the commands. The source hosted overlay renders with zero replicas and unverified affinity. Use the authorized preparation output for the first rollout.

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
    ReleasePath = 'scripts/releases/ci-31.json'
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

For subsequent hosted releases, omit `-HostedBootstrap`. Run the default dry run then request approval for `-Apply` and type `DEPLOY minikube/unitrack-hosted`. The script will reject drift beyond the image, verify rollback images, and use the existing Users, Equipment, Loans, Web rollout order and previous-image recovery checks. Keep the retained overlay and reports and verify readiness and health after rollback. First installation has no prior hosted images to restore. If it fails, stop before proceeding to the next workload and have the owner review the partial hosted install. This process changes workload images only. Database changes require a separate recovery plan. Local fallback uses the unchanged local namespace, local Auth/DB configuration, and default `-Environment Local`.

## Acceptance and approval

- The owner runs hosted database verification and confirms approved endpoints, TLS, roles, grants, and all six private account mappings. Share only results and blockers. Database DDL/DML, credential or role updates, identity changes, backups/exports, and dashboard changes each require owner authorization.
- After authorized deployment, account owners test original login, invalid login, correct dashboard, session refresh and logout. Verify UUID/profile match, correct role and lab, active state, direct route/API denial, and cross-lab enforcement.
- Check the existing catalogue, categories, kits/components, equipment history and original borrowing records using existing authorized read paths. Confirm all four Pods Ready, gateway routing and scoped database connectivity. Keep PostgreSQL and Auth data out of logs.
- Rehearse availability, overlap rejection, reservation, handover, custody evidence, return, status updates, category/equipment management, and rollback using isolated synthetic records. Hosted writes require approval, named test records and a cleanup or retention plan. Keep the synthetic environment available through the demonstration.
- Preparing the hosted images mutates the Minikube image store. Provisioning objects, applying manifests, and changing Secret values mutate Kubernetes. Read-only verification, offline rendering and server dry runs are different operations. None of these commands publishes to GHCR. Any future publish uses the existing exact-SHA approval and manual CI dispatch.

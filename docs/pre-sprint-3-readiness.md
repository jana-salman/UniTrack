# Pre-Sprint 3 readiness and local recovery

UniTrack uses four independently deployable Next.js targets. Web (3000) handles browser sessions and gateway requests. Users (3001), Equipment (3002), and Loans (3003) own the relevant business resources. Signed internal requests convey a verified actor, role, and lab. The backends use restricted PostgreSQL roles. Loans needs a direct or session-pooled connection for the session-affinity guarantees documented in the [Minikube overlay](../k8s/overlays/minikube/README.md). Docker and Kubernetes are the team's deployment path. Existing Vercel documentation records historical configuration.

## Auth environments

The configured Supabase project verifies email and password and issues the browser session. The local Users service independently requires an active profile for the Auth UUID and matching normalized email, and supplies role and lab from the application database. A UUID from a different Auth project does not acquire the same identity because the email happens to match. Current production-mode cookies are Secure and HttpOnly, with SameSite Lax. Keep the browser origin consistent across refresh, sign-in, and logout.

### Isolated local Auth

Keep the local project unlinked. Use four existing synthetic users (one for each role), with reserved test aliases such as unitrack-test-student@mail.aub.edu. If a synthetic user is missing, provision it once through the isolated local project's normal admin UI and confirm its UUID there. Store its password privately. Map only synthetic IDs with the recovery workflow below. Build Web with the local Auth origin reachable from inside Minikube and that project's publishable key. The default CI-published Web image contains synthetic compile-time configuration. See the [local deployment runbook](minikube-deployment-automation.md).

### Proposed hosted Auth with disposable application data

This mode requires explicit approval from the hosted project owner before inspection with privileged access or any connection or test. The hosted project would receive password authentication and session traffic over verified HTTPS. Web would receive user-scoped session material, while Users, Equipment, and Loans would continue using local restricted PostgreSQL Secrets and local internal signing credentials. Live sign-in can update hosted Auth session and sign-in metadata. An account owner must enter their own password through the normal login form.

1. Have the owner verify the intended project's HTTPS URL, public publishable key, password provider, and six existing Auth UUIDs and normalized emails in the authorized project dashboard. Verify application roles and labs separately with the owners. Store the reviewed mapping privately. The application overlay currently allows mail.aub.edu and aub.edu.lb.
2. Obtain approval for a reviewed, additive local-only fixture mapping. The isolated schema's profile ID references a minimal local Auth compatibility row. Provision each approved UUID there and the corresponding active application profile with the verified email, role, and local lab ID. Check for existing UUID or email conflicts and preserve original rows. The synthetic recovery command below deliberately accepts only reserved synthetic aliases and is for the isolated Auth mode.
3. Build a distinct local Web image from the same approved source revision as the backend images. Supply the approved hosted HTTPS origin and its corresponding public publishable key at build time. Keep backend database Secrets pointed at the disposable database and keep TLS validation enabled. Use the same localhost browser origin as the deployment's PUBLIC_WEB_ORIGIN.
4. With approval for real hosted sessions, have each account owner sign in, refresh, check their dashboard and forbidden routes, sign out, then verify protected routes reject the signed-out browser. Test writes with disposable application data only. Keep the previous local-Auth Web image available for rollback.

The hosted project, its publishable key, and its six mappings were unavailable for verification during this audit. The design above requires verified access before use.

## Recover an existing disposable Minikube database

Start Docker Desktop, your known local Minikube profile, and your unlinked local Auth project. Keep PostgreSQL on the loopback binding specified by the [database harness](../database/local-test/README.md). If the tmpfs data has been lost, the harness must initialize a fresh, dedicated disposable project and apply its migrations. The harness refuses to reuse an existing project. Inspect old state and obtain approval for any removal or reset. Recovery does not start, recreate, or delete containers or Kubernetes resources.

Verification mode requires the disposable server's Unix socket and loopback-published port. It runs a read-only SQL transaction and does not require an HBA edit. The loopback binding limits exposure, but Minikube can reach that listener through its host gateway. Before approving a repair, have the local operator review the disposable server's pg_hba.conf and back up that file privately. With approval, place the following rule before any host rule that could match the bootstrap login. Keep the local socket rule and the runtime logins' password-authentication rules intact. Reload with SELECT pg_reload_conf() through the disposable server's administrative Unix socket and confirm PostgreSQL has accepted the configuration. Repair checks that the first applicable host rule rejects bootstrap TCP access at all addresses and that the file has no parse errors or unapplied changes. The script makes no HBA edits.

~~~text
host all unitrack_local_test all reject
~~~

Run verify first from the repository root. The Auth HTTP check tests a loopback gateway on port 54321 by default. Specify LocalAuthPort for a different loopback port. The command checks the local Docker context, dedicated Compose labels and loopback PostgreSQL port, local Minikube node identity, synthetic schema markers, and restricted service role memberships. It then verifies rollout status and each active Pod's readiness and /health.

~~~powershell
./database/local-test/recover-minikube.ps1 -SyntheticProfiles '<private-local-fixture-map.json>'
kubectl --context=minikube --namespace=unitrack get pods
~~~

Store the optional map outside Git, with exactly four objects. In the unlinked local Supabase project's Authentication dashboard, confirm each synthetic email and UUID before preparing the map. Both unitrack-test- and unitrack-local-test- aliases are supported under the approved AUB domains. Verify the assigned application roles and lab separately. The values below are examples. The script checks the exact supplied UUID, email, role, and lab against the disposable database and requires lab 7001. Earlier maps can omit labId, which defaults to 7001. The Auth health probe verifies reachability. Identity verification in the local dashboard and the final browser login remain operator checks.

~~~json
[
  { "id": "00000000-0000-4000-8000-000000000011", "email": "unitrack-test-student@mail.aub.edu", "role": "student", "labId": 7001 },
  { "id": "00000000-0000-4000-8000-000000000012", "email": "unitrack-test-assistant@mail.aub.edu", "role": "lab_assistant", "labId": 7001 },
  { "id": "00000000-0000-4000-8000-000000000013", "email": "unitrack-test-professor@mail.aub.edu", "role": "professor", "labId": 7001 },
  { "id": "00000000-0000-4000-8000-000000000014", "email": "unitrack-test-manager@mail.aub.edu", "role": "lab_manager", "labId": 7001 }
]
~~~

Once the local target and mapping are verified, opt in to repair with:

~~~powershell
./database/local-test/recover-minikube.ps1 -Repair -SyntheticProfiles '<private-local-fixture-map.json>'
kubectl --context=minikube --namespace=unitrack get pods
~~~

The default check validates the supported runtime logins present for each service and reports a service with no supported login. It reads no Secret values. Pod readiness then exercises the configured database connection. The kubelet probes do not expose or identify the selected credential. Repair requires permission to read the three named local Secrets so it can identify the exact login each Deployment uses. It checks the expected Secret key and the disposable database at host.minikube.internal:55433. Only a missing configured login gets a PostgreSQL SCRAM verifier derived from its Secret password in memory. Use the existing printable ASCII local password format and avoid concurrent credential changes. Passwords stay out of command arguments, files, and output. A Secret lookup or validation failure stops repair before database writes. The repair transaction retains existing passwords and Kubernetes Secrets, and inserts missing local mapped profiles. It may correct the two original harness profiles' legacy test emails when their UUID, role, and lab match. A conflicting existing profile or unexpected membership aborts the transaction.

Supported login names are unitrack_users_minikube_runtime, unitrack_equipment_minikube_runtime, and unitrack_loans_minikube_runtime, plus the original unitrack_users_local, unitrack_equipment_local, and unitrack_loans_local names. Each must inherit only its corresponding restricted service group. Recovery has no Auth-admin access. Confirm four 1/1 Ready Pods and verify identity and project selection with isolated browser login after the health checks pass.

## Acceptance evidence and follow-up

- Workspace tests exercise the role routing, login service, signed gateway and backend permission checks, reservations, handover and return behavior. The isolated PostgreSQL suites exercise the migration, kit, session-affine reservation paths, custody and handover records with restricted roles. Run the browser login and complete operation chain separately with the local fixtures.
- Check the release CI run before selecting images. New publishing uses the existing public package names with a pre-push image audit and exact-SHA approval. See the [publishing runbook](ghcr-publishing.md).
- Keep the approved digest-based Minikube workflow. The current local automation tests cover rendering, preflight, rollout, and recovery with simulated external operations. Live acceptance still requires a verified local Docker/Minikube/isolated Auth environment.
- The audit found development dependency advisories affecting Vitest/tinypool and the lint/test toolchain. Review remediation in a separate change and keep any development test services isolated. The production-only npm audit reported no findings at the audited revision.

## Class demonstration

Use the running isolated installation and the existing synthetic accounts. Check the disposable PostgreSQL service and unlinked local Auth project in verification mode first. No rollout, repair, replica change, or database reset is needed for a healthy installation.

~~~powershell
./database/local-test/recover-minikube.ps1 -SyntheticProfiles '<path-to-verified-synthetic-map.json>'
kubectl --context=minikube --namespace=unitrack get deployments,pods,services,configmaps
kubectl --context=minikube --namespace=unitrack rollout history deployment/web
kubectl --context=minikube --namespace=unitrack port-forward service/web 4300:3000
~~~

1. Open http://localhost:4300 in a dedicated browser profile. Sign in with a synthetic Student account through the normal form. Verify the dashboard, refresh, catalogue search and filters, equipment detail and availability. Select an eligible, available demo item in the synthetic lab and submit a reservation. Check it appears in My Reservations.
2. Sign out. Verify the protected dashboard redirects to login. Sign in as the synthetic Lab Assistant for the same lab and open the eligible pickup. Complete the required checks and handover. Verify the item is checked out and the Student's reservation shows the loan.
3. Record a return, save the required condition information, and verify that the loan closes and the equipment state matches the condition. Verify the reservation, loan, condition records, and item status history on the disposable PostgreSQL database. Use the [existing handover verification guide](handover-s2-09.md) for the SQL checks and its fixture-specific identifiers.
4. Show the Professor and Lab Manager dashboards with their synthetic accounts and verify the Student cannot open management routes. Use separate, explicitly approved disposable tests for a live scale change, image update, or forced rollback. The healthy demo cluster needs only the readiness and health checks above.

If the browser origin differs, use the port that matches the running Web deployment's PUBLIC_WEB_ORIGIN. Use the environment-specific Web build already installed on the laptop. The CI Web image is for smoke tests. Keep passwords, JWTs, Secret output, and connection strings out of the demonstration.

# UniTrack hosted integration continuation handover

## Start here

UniTrack is an EECE 430 university equipment management and lending project. The current objective is to bring the four existing services up on Minikube against the original hosted Supabase Auth project and PostgreSQL records, preserving the six original identities and the working synthetic fallback. Implementation is prepared and tested. Hosted acceptance is pending. Do not rerun completed application suites, migration rehearsals, or the TLS-only investigation unless a specific regression or material change warrants it.

Repository: [jana-salman/UniTrack](https://github.com/jana-salman/UniTrack). Continue on feature/hosted-supabase-kubernetes-integration in [draft PR #41](https://github.com/jana-salman/UniTrack/pull/41). At the handover, main's implementation base was bb05d421b5c801cf755b2dad91cf6069043d1762 and the remote feature branch contained all recovery commits through 485890a13dabf7681209f62025f262c0a540c883. This documentation commit follows them. Preserve incoming changes and use the actual feature tip. JS's [technical handover](hosted-integration-handover.md) and [integration runbook](hosted-supabase-kubernetes-integration.md) contain the reviewed cutover procedure. The [owner guide](hosted-supabase-owner-verification.md) holds the private-input and sanitized-output templates. The [recovery guide](hosted-supabase-recovery.md) holds the exact encryption and isolated restore commands.

~~~powershell
git status --short --branch
git fetch origin feature/hosted-supabase-kubernetes-integration
git rev-parse origin/feature/hosted-supabase-kubernetes-integration
# Only if already on the feature branch with a clean working tree:
git merge --ff-only origin/feature/hosted-supabase-kubernetes-integration
git log -8 --oneline
~~~

If the tree has local work, preserve it and use a detached worktree of the verified remote revision. Stop if the branch cannot be verified. Keep PR #41 draft and unmerged. GitHub and Docker downloads have previously been intermittent on this workstation.

## Architecture and operational boundaries

| Component | Port | Responsibility |
| --- | --- | --- |
| Web | 3000 | Next.js browser UI, Supabase Auth/session, role-dependent navigation and API gateway. Supabase public URL/key are baked in at build time. No database URL or privileged database connection. |
| Users | 3001 | Profiles, authoritative UUID-to-profile mapping, roles and lab authorization. |
| Equipment | 3002 | Categories, items, kits and status/history. |
| Loans | 3003 | Availability, reservations, handover, custody, returns and consistency. Its return Saga requires PostgreSQL session-affine connectivity for session advisory locks across transactions. |

Each backend uses its own restricted login in the same PostgreSQL database. Internal calls use the existing signed JWT mechanism and namespace-local Services. Preserve the original university email domains mail.aub.edu and aub.edu.lb. The synthetic environment remains minikube/unitrack on Web port 4300. The hosted rollout is prepared for minikube/unitrack-hosted on port 4301. The source hosted overlay renders with zero replicas and Loans session affinity unverified. Its CA and Secret references are namespace-scoped. Do not provision them during preparation.

## Completed implementation and history

| Work | Revision or PR | Outcome |
| --- | --- | --- |
| Backend release pins | [PR #35](https://github.com/jana-salman/UniTrack/pull/35), merge 02c4545 | The local fallback retains its immutable release record in scripts/releases/step4c1.json. |
| Step 4C.2 | [PR #36](https://github.com/jana-salman/UniTrack/pull/36), feature/minikube-deployment-automation, merge 1a40ade | 20d293f added verified Minikube deployment automation. e01c267 fixed generated Pod health JavaScript quoting and added syntax regression coverage. 3267d33 verified imported OCI config digests. c28c287 made rollout and rollback health independent of historical and transient warning events. |
| Pre-Sprint 3 | [PR #37](https://github.com/jana-salman/UniTrack/pull/37), merge 1688337 | Auth/profile fixes and disposable PostgreSQL verification/recovery. Use database/local-test only with a disposable database. |
| Publishing | PRs [#38](https://github.com/jana-salman/UniTrack/pull/38), [#39](https://github.com/jana-salman/UniTrack/pull/39), [#40](https://github.com/jana-salman/UniTrack/pull/40) | The private-package attempt and bootstrap were superseded by the four original audited public GHCR packages in PR #40. Exact main SHA approval, publisher-only package write permissions, immutable versioned digests, CI provenance, and pre-push audit are retained. |
| Hosted implementation | [PR #41](https://github.com/jana-salman/UniTrack/pull/41), 45aca39, c34dd86, 7e38a2a | Separate hosted overlay, active project check against the approved Web template, credential routing and TLS guards, owner-approved image preparation, create-only first installation, reuse of rollback for later deployments. |
| Owner verification | f21ee04, 1035d14 | Added read-only aggregate record-integrity query and owner execution package. It exposes no account identifiers. |
| JS cutover handover | 51e31b04d36a4e39a9de9befbbb863f875596af4 | Actual hosted catalog/account/data checkpoint, supplemental S2-05 preflight, rehearsed migration ACL correction, Loans runtime-only connection validation and helper, expanded disposable tests. |
| Recovery preparation | 4030883, 37c4b48, 485890a | Encrypted logical archive tooling, isolated PostgreSQL smoke-restore guards and placeholder policy roles, tests and custody/storage documentation. All three are on the feature branch. |

Step 4C.2 entry points are [deploy-minikube.ps1](../scripts/deploy-minikube.ps1), [MinikubeDeployment.psm1](../scripts/MinikubeDeployment.psm1), [test-deploy-minikube.ps1](../scripts/test-deploy-minikube.ps1) and the [automation runbook](minikube-deployment-automation.md). Dry run validates provenance, context, overlay, prior image availability, and server-side image patches without importing images or persisting resources. Apply requires the exact confirmation. It updates Users, Equipment, Loans, then Web. It verifies rollout status, Deployment conditions/counts, the active ReplicaSet and Ready Pods, runtime image, restarts and health. It diagnoses warnings without allowing outgoing or transient warnings to veto a healthy rollout. On failure it verifies restored previous images, replicas, readiness and health in reverse order. A Step 4C.2 live attempt exposed this warning bug: Web rolled back to its previous image and independent checks found four Ready Pods with zero restarts. The subsequent regression tests cover the correction. An image rollback does not undo database changes.

Publishing entry points are [.github/workflows/unitrack-ci.yml](../.github/workflows/unitrack-ci.yml), the image audit scripts under .github/scripts, and the [GHCR runbook](ghcr-publishing.md). Keep the original public GHCR names. PR #40's scanner fix was scoped to an exact Debian GnuTLS binary containing six published self-test vectors and an exact empty npm config path. Eight historical Linux/amd64 digests passed configuration/layer audits. Other versions and platforms were outside that review. Explicit approval via UNITRACK_GHCR_APPROVED_SHA and manual dispatch remains required for any new publish.

## Test and verification record

| Evidence | Actual result and boundary |
| --- | --- |
| [PR #40 final CI](https://github.com/jana-salman/UniTrack/actions/runs/46462412046) | 980 workspace tests passed, 50 database-dependent tests skipped, all four Docker builds, offline health checks and image audits passed. Nine scanner tests and 46 mocked deployment tests passed. |
| [PR #41 implementation CI](https://github.com/jana-salman/UniTrack/actions/runs/46474561717) | 980 passed and 50 skipped. Lint, type checks, production builds, four Docker builds, HTTP 200 health smoke checks and audits passed. Publishing skipped. |
| PR #41 disposable PostgreSQL 17 | 50 database-dependent app tests passed and 26 baseline/migration/verification files passed, including legacy returned-loan data. Six synthetic account mappings passed; empty input and a wrong role failed as intended. Eight owner SQL scripts executed on disposable PostgreSQL. |
| JS handover at 51e31b0 | 1,030 passing workspace tests including the 50 database integration tests, 56 deployment automation tests, all four production builds, lint and type checks. Disposable migration chain reached 31/31 signatures and all five final Loans flags. Zero-replica hosted overlay confirmed offline. These were JS's results and need not be rerun for preparation. |
| Recovery tests | Three focused Node tests passed. Native disposable PG17 encrypted export and authenticated restore passed; fixture Auth identities, Auth/profile counts, equipment and loan inventory passed. Wrong key, ciphertext tampering/truncation, bad hash, failed producer/encryptor, overwrite, unsafe destination, interrupted streams, and missing authorization were rejected in the tested cases. |
| Docker status | Phase 5 started Docker Desktop, checked desktop-linux, and verified a disposable isolation probe had network=none, no published ports, and no bind mounts, followed by cleanup. The complete PostgreSQL 17 Docker restore was deferred during download. At this documentation handover postgres:17 is now locally inspectable, image ID sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9. No Docker restore was run in the documentation task. This is the next synthetic test. |

## Hosted checkpoint and exact migration plan

JS's authorized inspection observed PostgreSQL 17.11, original-project Auth settings returning HTTP 200, 16/31 catalog signatures, 10 existing RLS-enabled application tables with primary keys, and a missing reservation_resources table. 002-005 and C430PRJCT-41 signature checks passed and 003-005 and 006 postflights passed. Four data-preflight flags were false, nine record-integrity counts zero, and all five supplemental S2-05 counts zero. All six current Auth accounts matched active application profiles under the approved domain policy. Historical identity preservation against an independent original baseline is still partial. Keep the baseline private. All six examined dev/runtime role shapes passed catalog checks. Actual restricted Users and Equipment development logins passed on port 6543 with hostname validation. Roles in a catalog do not prove runtime access.

The 006 boundary had Loans return UPDATE present and four pending final grant flags. No pending migration or hosted permission correction was executed. Do not replay the confirmed baseline: 002, C430PRJCT-41, 003-006. JS rehearsed the following six files in database/migrations. The migration file SHA-256s must be computed from the exact approved bytes at cutover. Compare live definitions and staged gates rather than relying on file presence.

| Order | Migration | Expected gate and impact |
| --- | --- | --- |
| 1 | S2-02_no_double_booking.sql | 17 signatures. Install btree_gist as needed and add confirmed reservation exclusion. Stop on existing conflicting definitions or overlaps. |
| 2 | C430PRJCT-40_S2-09_handover_confirmation.sql | 23. Handover operation and staff verification fields, foreign key/constraint, immutable confirmation and scoped grants. |
| 3 | 007_custody_record_protection.sql | 26. Protect condition and custody records, require return completion on commit, narrow Loans updates to return columns. Preserve legacy returned rows. |
| 4 | S2-05_kit_management.sql | 30. Reuse existing kits/components, create and backfill reservation_resources, install resource exclusions, enforce RLS, remove direct browser access for PUBLIC, anon and authenticated. Preserve scoped service grants. Stop if the target table already exists or any of the five preflight counts is nonzero. |
| 5 | S2-01_reservation_permissions.sql | 30 and all five final Loans flags true. Column-scoped reservation insert/status update and confirmed-only insert policy. |
| 6 | S2-01_reservation_status_protection.sql | 31, 11 RLS-enabled application tables, final grants, data checks and account-preservation verification. Guard transitions against inconsistent handover or fulfillment. |

Do not schedule the write window until both Loans and recovery gates pass. Re-run the read-only catalog/data checks immediately before the separately approved window and verify the deployed Vercel application's compatibility with narrower grants. Use each migration's transaction, hostname-verified TLS, ON_ERROR_STOP, 3s lock and 90s statement timeouts, one file at a time. Stop on unexpected schema, grants, row counts, lock timeout or failed stage. Earlier commits remain installed if a later stage fails. Verify last committed stage privately and review a forward fix before seeking separate restore approval. Use the runbook's [execution procedure](hosted-supabase-kubernetes-integration.md#execution-after-separate-ddl-approval).

Relevant probes under [database/verification](../database/verification) are hosted-schema-read-only.sql, hosted-data-preflight-read-only.sql, hosted-record-integrity-read-only.sql, hosted-s2-05-preflight-read-only.sql, hosted-accounts-read-only.sql, hosted-loans-session-read-only.sql, and the 003-005 and 006 pre/postflights. The 006 postflight describes baseline grants, so compare its expected differences after later stages.

## Loans runtime blocker

The existing restricted unitrack_loans_runtime role and membership were confirmed. Its password has not been recovered. No approved secret reference or retrieval channel was supplied. The available local development credential belongs to a different identity and cannot satisfy the deployment validator. JS's previous approved TLS-only probe checked the CA/hostname on 5432. Runtime authentication, service permissions on the selected connection and session affinity remain unverified. The repo shows the prepared hosted installation as an intended consumer. Other actual consumers such as deployed services, jobs or external environments are unknown.

1. Obtain the owner-approved existing secret reference and access through the agreed channel. Never accept the password in chat. Verify original project, approved dashboard Session pooler hostname, dashboard CA, and local PostgreSQL 17 image. Run the pinned helper in an interactive terminal using its private password prompt.
2. Repeat across independent connections under normal pooler activity. Confirm the dashboard session mode and expect observed_same_backend, login_role_unchanged, and restricted_login to be true. Compare effective read and denied permissions against the catalog evidence. A stable PID alone does not prove mode. Kubernetes-to-hosted connectivity remains a separate test.
3. If the secret is unavailable, finish a consumer inventory from approved metadata. Request separately scoped approval to rotate only unitrack_loans_runtime. The authorized role administrator would use interactive psql with verified TLS and the private prompt, store the replacement securely, coordinate consumer configuration and pool recycle, and rerun the probe. Unknown old credentials cannot be restored. If consumer impact cannot be bounded, stop and review a dedicated replacement login with narrowly scoped validator changes. Do not substitute the development login or an administrator.

~~~powershell
docker --context desktop-linux image inspect postgres:17 --format '{{.Id}}'
./scripts/verify-hosted-loans-session.ps1 -PoolerHost '<approved-dashboard-session-pooler-host>' -CaCertificatePath '<absolute-dashboard-ca-path>'
# Only after separate rotation approval, inside the authorized interactive psql session:
# \password unitrack_loans_runtime
~~~

## Backup and restoration gate

At JS's checkpoint no usable managed recovery point was listed and PITR was disabled. Reconfirm with the owner. Favor a usable managed restore point if it satisfies recovery requirements. Otherwise use the approved logical export after the owner has agreed to all arrangements. Proposed destination is C:\UniTrack-Secure-Recovery on an owner-approved encrypted NTFS volume with restricted access, outside the AUB OneDrive workspace and Git. Phase 5 observed 242.4 GiB free on NTFS, directory absent, and BitLocker status denied. Encryption, ACL, redirect/sync status, and approved destination are still unverified. Use a different approved encrypted volume if C cannot be approved. Docker's VHDX was found under local Docker WSL storage on C outside OneDrive, but its volume protection must be verified before restoring real data. Synthetic testing may continue without hosted data.

JS or the authorized project owner is the proposed private-key custodian. Keep the encrypted private key separate and let the custodian unlock it locally. Pin the approved RSA certificate fingerprint. Proposed retention is through Sprint 3 and final acceptance plus 30 days, subject to institutional policy and owner agreement. Record custody, access, UTC snapshot, archive hash, scope/exclusions, restore outcome, downtime/data-loss agreement, and disposal. Delete only specifically identified artifacts according to the agreed policy.

The [recovery guide](hosted-supabase-recovery.md) describes native PG17 custom-format streaming through OpenSSL CMS AES-256-GCM. Only ciphertext is published to the archive path and both processes must succeed. Authenticated decryption plus SHA-256 and restore validation are separate checks. No actual recovery key or hosted archive was created. Use an existing owner-authorized export-capable identity over the approved session pooler on port 5432 and verify-full; enter the secret in the local prompt. Restricted service roles do not cover the full recovery scope. Have the owner choose the minimum approved scope first. The helper currently dumps the full database. Review application and Auth scope and any exclusions for unnecessary session/token or unrelated data before running it against hosted Supabase. No owner agreement for such an export exists yet.

Archive scope must preserve schema, original equipment/catalogue/labs/profiles/kits/reservations/loans/returns/condition and status history, object definitions, constraints, indexes, sequences, migration history where present, grants/RLS, and the six Auth user and identity mappings. Capture cluster-global roles/memberships separately as metadata without passwords. Inventory Storage objects and managed project settings if used, including Auth providers, webhooks, service secrets and integrations. A PostgreSQL archive is not a complete Supabase project copy. The first smoke restore strips owners and ACLs and uses a disposable, network-disabled Docker PostgreSQL 17 container and its fixed Unix socket; it checks required tables then removes only its own container and anonymous storage. It cannot prove AUTH password-based sign-in or effective production ACLs. Use a separately agreed Supabase-compatible isolated target with outbound mail, callbacks and webhooks disabled and no route to the original database. Verify private Auth mappings, role grants, RLS, application counts and dependencies, and any owner-approved representative sign-in. Owner must accept limitations before DDL. [Supabase backup limits](https://supabase.com/docs/guides/platform/backups) and [Supabase restore guidance](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

Next run the synthetic Docker smoke rehearsal using a disposable synthetic PostgreSQL 17 archive and test certificate. Use existing phase-5 local fixtures only if still available and positively identified as synthetic, or regenerate from the disposable test setup. Do not use original records. On Windows the discovered OpenSSL executable was C:\Program Files\Git\mingw64\bin\openssl.exe. Record image ID, successful restore, then verify disposable container/volume cleanup. Command examples:

~~~powershell
docker --context desktop-linux info --format '{{.ServerVersion}}'
docker --context desktop-linux image inspect postgres:17 --format '{{.Id}}'
node --test scripts/test-hosted-recovery.mjs
$archive = '<absolute-synthetic-archive.dump.cms>'
$openssl = 'C:\Program Files\Git\mingw64\bin\openssl.exe'
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
node scripts/hosted-recovery.mjs verify $archive $openssl $hash '<absolute-synthetic-certificate>' '<absolute-synthetic-private-key>'
node scripts/hosted-recovery.mjs rehearse $archive $openssl $hash '<absolute-synthetic-certificate>' '<absolute-synthetic-private-key>' ISOLATED-RESTORE-APPROVED
~~~

Use the commands in the recovery guide for any real export only after all owner agreements and isolation checks. Stop if the wrong project/role/CA/certificate is presented, image provenance or disk encryption cannot be established, the scope is ambiguous, dump or encryption fails, archive authentication fails, the restore target is not isolated, record counts or constraints differ, required Auth data is missing, or the owner has not signed off on recoverability.

## Approvals and execution order

**Authorized by JS:** Phase 2 read-only original project verification through an owner-approved access channel, Phase 3 review and local preparation, Phase 4 procedure preparation and disposable testing, and Phase 5 retrieval/use of the existing runtime credential via an explicitly authorized channel and execution of the reviewed read-only Loans probe. Investigation of consumers through authorized metadata is permitted. Phase 5 approves export and isolated restoration **in principle only**. Do not export until JS agrees to all five items: storage destination and protection, key custodian, retention, existing export access method/scope, and isolated restore target/security. No actual access or backup confirmation has been supplied.

**Still separate approvals:** Password rotation or replacement login; grants, schema, data or Auth changes; changing backup project settings/PITR or handling an actual copy before agreement; in-place recovery; the exact six hosted migrations and write window; hosted namespace, CA, Secret provisioning, image preparation and workload creation; account-owner sign-in tests and hosted write tests; publishing or release variables; changing Vercel settings; and merging PR #41.

1. Sync the branch. Continue the synthetic Docker rehearsal now that the image is local. Check isolation and cleanup. Confirm storage protection before any real data.
2. In parallel, obtain the approved existing Loans secret reference and run the read-only runtime probe. If inaccessible, inventory consumers then stop for a separate decision before rotation.
3. Obtain JS's five-part backup agreement. Inspect the minimum export scope using an approved access method. Export only after agreement and isolation validation. Verify integrity, disposable PostgreSQL recovery and the approved managed/Auth recovery scope. Record owner acceptance and the restore objective.
4. Re-run time-sensitive read-only gates, check Vercel compatibility and private identity baseline, and obtain approval for the exact six files and maintenance window. Apply and verify one stage at a time according to the runbook.
5. For the first hosted rollout, the current plan uses [scripts/releases/ci-31.json](../scripts/releases/ci-31.json), [CI #31 run 46465600452](https://github.com/jana-salman/UniTrack/actions/runs/46465600452) at bb05d421. The three backends are digest-pinned and Web builds locally from the matching source using only the public Auth settings. PR #41 adds operational/DB/test changes; no new app image publish is required by the current plan. Verify exact provenance, package labels, release metadata, and compatibility at deployment.
6. After database gates and separate approvals, provision only unitrack-hosted with its CA and scoped Secrets. Follow the [runbook](hosted-supabase-kubernetes-integration.md#dry-run-prepare-and-deploy) for the exact hosted splat. Dry run first with ./scripts/deploy-minikube.ps1 @hosted -HostedBootstrap. With separate approval prepare images using -HostedBootstrap -Apply and type PREPARE minikube/unitrack-hosted. Verify deployment.json is prepared. After workload approval create dependencies then Users, Equipment, Loans and Web, waiting for each rollout. Keep port 4300 and namespace unitrack untouched.
7. Conduct acceptance under the separate scopes below. Document verified outcomes and unresolved gaps. Keep the PR draft until the owner decides otherwise.

## Final acceptance

### Hosted browser acceptance on 1 December 2026

The operator reported the following manual checks passed at `http://localhost:4301` while the database write pause was active. These checks made no application record changes.

- Lab Assistant sign-in opened the correct dashboard. The equipment catalogue showed existing records, availability, and condition statuses. Name search, category filtering, asset-code lookup, and replacement QR label display passed.
- Manual UUID identification and reservation/loan matching passed.
- Sign-out and fresh sign-in with an original Student account opened the correct dashboard. Existing reservations and historical return-problem records were visible, and the session persisted after refreshing.
- Unauthenticated dashboard access redirected to the login page. Student access to the staff-only `/scan` page returned Access Denied.

With demo writes authorized, the operator confirmed a Student reservation for Digital Multimeter 1 (`DEMO-ELEC-008`) on 2–3 December 2026. A second attempt for the same item and dates was rejected as an overlap. A read-only check found exactly one matching reservation in `confirmed` status. The multimeter reservation was left unchanged during the subsequent demo.

On 1 December, the operator completed the authorized same-day reservation-to-return workflow for FPGA Development Board 1 (`DEMO-ELEC-001`). The reservation was confirmed, manual UUID identification matched it, and pickup eligibility passed. Staff handover changed the item to Borrowed, the active loan was retrieved, and the on-time return changed the item back to Available. The owner approved retaining the demo evidence.

A focused read-only database check verified one fulfilled reservation linked to one closed, on-time loan, with matching equipment, borrower, and lab. It found one pickup condition record and one return condition record. The recorded return condition and current item condition were both `good`. The history entries linked to the exact handover and return operations showed `available` → `checked_out` → `available` in order.

- **S1-09 and S1-13 — Laptop camera PASS.** The laptop camera scanned the FPGA equipment QR label displayed on a phone and automatically identified the correct item.
- **S1-13 — Permission denial and fallback PASS.** With camera access blocked, the scanner displayed the denial message. Manual UUID entry identified the correct equipment while the block remained in effect.
- **S1-13 — Android Chrome and iPhone Safari UNVERIFIED.** Native phone-browser scans were deferred.

- **S1-05 — Original account sign-in PASS.** All six original accounts signed in to the hosted Kubernetes deployment: three Students, one Professor, one Lab Assistant, and one Lab Manager.
- **S1-06 — Dashboard and role routing PASS.** All six accounts showed their expected role dashboard and laboratory assignment, with correct navigation for all four roles. The representative authorization evidence is the signed-out dashboard redirect and Student denial on `/scan` recorded above. The refresh result applies to the one Student session recorded above.
- **C430PRJCT-28 — Manager navigation PASS.** The Lab Manager saw the expected role-specific navigation, including the Equipment and Categories entries covered by this card.

All six current account/profile mappings were preserved. Historical identity verification against the original baseline remains partial. Port 4300 was left untouched, and the local fallback was absent from the tested Minikube profile.

Add the sanitized acceptance outcome to PR #41, obtain review of the final diff and required checks, and request owner approval before marking the draft ready or merging.

- Recovery: protective configuration verified, approved archive authenticated and restored, app data/schema/roles and the six original identities recoverable within the agreed scope, managed limitations accepted.
- Database: all 31 signatures and five final Loans flags, 11 intended RLS tables, protected reservation resources, expected effective grants and cross-service denials, legacy data and all six current account/profile mappings preserved.
- Infrastructure: four Ready Deployments with exact image IDs, successful health and readiness probes, no unexplained restarts, functioning internal Services and actual scoped Pod database connections. Hosted on `localhost:4301`. Port 4300 was left untouched, and the local fallback was absent from the tested Minikube profile.
- Account-owner acceptance: all six original sign-ins, expected role dashboards, laboratory assignments, and navigation passed. The representative session and authorization results are recorded above.
- Authorized reads: existing equipment/categories/kits and reservations/loans displayed correctly. Hosted write tests require named test records, accounts and cleanup/retention agreement. Verify availability, reservation and overlap protection, Lab Assistant handover, return, equipment status/condition history, manager updates, and refusal of unauthorized operations. Preserve original records.

## Ready-to-paste Codex continuation prompt

~~~text
Continue UniTrack hosted Supabase cutover on jana-salman/UniTrack, existing branch feature/hosted-supabase-kubernetes-integration and draft PR #41. Read docs/hosted-integration-continuation-handover.md, then use its linked JS handover, integration runbook and recovery guide. Sync the verified remote tip without disturbing local work. Treat the completed implementation, 1,030 workspace/56 deployment tests and the local migration rehearsal as baseline; do not repeat them without a regression.

Start with the pending synthetic network-isolated PostgreSQL 17 Docker restore and cleanup (the image was locally available at handover), and resolve the approved Loans secret-reference blocker. JS approved retrieval and read-only use of the existing unitrack_loans_runtime secret through an explicitly authorized channel. None was supplied at handover. Run the pinned helper only once that access is arranged; use the approved session pooler, port 5432, dashboard CA and private prompt. If unavailable, inventory consumers and prepare an approval request; do not rotate.

JS approved export/isolated restoration only in principle. Do not handle actual hosted data until she explicitly agrees to destination/encryption/ACLs, key custody, retention, existing export access and minimum scope, and isolated restore target/security. Verify native/Docker storage protection, managed Auth recovery limits, and the actual restore before seeking the six-file migration approval. Separate approval is required for rotation, new logins/grants, backups outside the agreed scope, hosted writes or migration, Kubernetes provisioning/deploy, hosted login tests, release publication/settings and PR merge. Preserve minikube/unitrack:4300; hosted work targets unitrack-hosted:4301 only after approval. Never request or print credentials, account mappings or private records. Report actual verified results and exact outstanding gates.
~~~

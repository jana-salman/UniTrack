# Hosted backup and Loans recovery

Use this procedure with the [cutover handover](hosted-integration-handover.md). The owner reported no usable restore point and PITR disabled. Confirm current recovery options before requesting an export.

## Loans runtime credential

The original project reported a restricted unitrack_loans_runtime role with the expected group membership. The deployment validator and probe require this identity; the development login is separate. The provisioning history, existing secret reference, and current consumers of the runtime login are unverified.

1. Prefer owner-approved retrieval of the existing runtime secret. Obtain authorized use of the secret-store reference. Use the existing helper with the dashboard-approved session pooler and CA. No credential value belongs in chat, flags, source, or logs.
2. If the owner confirms the secret is unavailable, the preferred corrective action is a coordinated rotation of only unitrack_loans_runtime after inventorying its consumers. Under separate approval, the owner or an administrator authorized over this exact role opens verified TLS psql and runs the interactive command below. Use an approved password generator and record the new secret in the approved store. Existing connections may remain until recycled. New connections with the old credential will fail. Coordinate consumer Secret updates and pool recycling separately. The unknown password is unavailable as rollback. Recovery after a failed rotation is an owner-approved reset and synchronized consumer updates.
3. If a consumer cannot tolerate rotation, stop and review a dedicated replacement login. That option needs a narrowly reviewed change to the validator and probe, owner role/membership approval and isolated ACL tests. Grant only the existing Loans group. The replacement should own no schemas or tables and have no grant authority, role creation, database creation, replication, superuser, or RLS bypass. Retire it only after disconnection and ownership/dependency checks. Using the development login is unsuitable because it defeats the runtime identity gate.

~~~text
\password unitrack_loans_runtime
~~~

After approved retrieval or rotation, confirm the actual login belongs only to its expected service group and retains scoped allow/deny privileges using the existing catalog checks. Run the pinned read-only probe in separate client sessions under normal pooler activity. Confirm Session pooler mode in the dashboard. Expect observed_same_backend, login_role_unchanged, and restricted_login all true. The earlier TLS-only probe does not establish runtime authentication, pooler affinity, or Kubernetes connectivity.

~~~powershell
docker --context desktop-linux image inspect postgres:17 --format '{{.Id}}'
./scripts/verify-hosted-loans-session.ps1 -PoolerHost '<approved-dashboard-session-pooler-host>' -CaCertificatePath '<absolute-dashboard-ca-path>'
~~~

## Backup scope and recovery boundaries

- Prefer a usable owner-approved managed restore point when available and adequate. Otherwise authorize a PostgreSQL 17 logical snapshot over the original dashboard session-pooler hostname on port 5432 with the approved CA and verify-full. The helper fixes that route. A direct connection would need separate review. Logical export reads a consistent snapshot and takes ordinary shared locks. It requires an existing authorized export identity with read access across the intended schemas and rows. Runtime service logins and the publishable key are insufficient. An RLS access error stops the export.
- The archive includes accessible database schemas, application rows, Auth users and identities where accessible, migration history where present, constraints, indexes, sequences, functions, triggers, RLS, extension definitions, object owners and grants. It excludes cluster-global roles and passwords. Capture a private metadata-only inventory of custom roles, memberships, ownership mappings, and runtime credential references. Schema versions and installed extension binaries must be compatible at the recovery target.
- Database Auth data may contain password verifiers, sessions, and private identity-provider data. Approve this scope explicitly. Restored Auth tables alone cannot prove functional sign-in. In an approved compatible isolated Supabase target, check UUIDs and identity/provider links and verify representative Auth behavior only after separate approval. Disable outbound mail, OAuth callbacks, webhooks and other integrations before using copied data. Have the owner accept any limitations if password-based recovery cannot be rehearsed.
- Confirm whether the project uses Storage, customized Auth or provider settings, Edge Functions, project secrets, or other integrations. These require separate recovery arrangements where applicable. Database backups contain Storage metadata, while Storage objects are handled separately. Managed daily backups can require reprovisioning custom role passwords. [Supabase backups](https://supabase.com/docs/guides/platform/backups) and [managed restore procedure](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

## Encrypted export

Use an approved local encrypted NTFS volume. R:\UniTrack-Recovery is illustrative. Confirm restricted access for the custodians, verify the directory is outside the OneDrive workspace and all sync providers, and keep the recovery private key encrypted in a separately controlled location. The tool rejects repository and recognized synced destinations. The operator must confirm encryption-at-rest, filesystem ACLs and absence of other synchronization. Verify the recovery custodian can unlock the private key and pin the approved recipient RSA certificate fingerprint via the owner channel before export.

The workstation has native PostgreSQL 17 clients and Git for Windows OpenSSL 3.5.5. The helper streams the custom archive through OpenSSL CMS AES-256-GCM. It publishes ciphertext only after both processes succeed and refuses to overwrite a prior archive. No plaintext archive is written. Existing backup access must be approved even though the export does not mutate hosted data.

After approval, run in a private interactive terminal from the repository root. Enter the approved export password only at the hidden pg_dump prompt.

~~~powershell
$archive = 'R:\UniTrack-Recovery\pre-cutover.dump.cms'
$openssl = 'C:\Program Files\Git\mingw64\bin\openssl.exe'
node scripts/hosted-recovery.mjs backup $archive $openssl '<approved-project-ref>' '<dashboard-session-pooler-host>' '<export-role-base-name>' '<absolute-dashboard-ca-path>' '<absolute-recipient-certificate-path>' '<lowercase-certificate-sha256-without-colons>' EXPORT-APPROVED
~~~

Stop on error. Check the approved destination for the exact randomly named ciphertext partial if the process was killed before cleanup. Avoid wildcard deletion. Record the snapshot time and coordinate writes according to the change window.

## Isolated restore

After approval to handle the copied data and use the recovery key, verify that the Docker Desktop VM and its volume storage also reside on approved encrypted, unsynchronized storage. PostgreSQL writes restored plaintext inside the isolated database volume during the rehearsal. If that storage cannot be verified, stop before restoring actual data.

~~~powershell
$hash = '<archive-sha256-from-private-manifest>'
$cert = '<absolute-recipient-certificate-path>'
$key = '<absolute-separately-stored-encrypted-private-key-path>'
node scripts/hosted-recovery.mjs verify $archive $openssl $hash $cert $key
node scripts/hosted-recovery.mjs rehearse $archive $openssl $hash $cert $key ISOLATED-RESTORE-APPROVED
~~~

Enter the private-key passphrase only at OpenSSL's local prompt. Verify authenticates all ciphertext and checks the recorded hash. Rehearse first authenticates the archive, then restores over the Unix socket of a freshly created local Docker postgres:17 container with no network, ports or host mounts. It strips ownership and ACL restoration for this first smoke test, checks required application and Auth tables, then removes only that container and its anonymous volume. It accepts no destination host or existing container. Managed extensions or objects may fail on plain PostgreSQL. Stop on any failure. This stage cannot establish Supabase Auth, managed-state, or actual application recoverability.

For recovery acceptance, use the owner's separately approved isolated Supabase-compatible restore target with outbound integrations disabled and no route to the original host. Follow the supported role, schema and data restore process. Compare aggregate table counts and private original UUID/profile and Auth-provider mappings, migration history, extensions, constraints, indexes, sequences, functions, triggers, RLS and effective grants against the source checkpoint. Run the existing read-only data reports at the correct migration boundary. Rehearse access for the three restricted identities, and approved representative Auth and application checks. If any coverage remains unavailable, record the limitation and get owner acceptance before scheduling DDL. A hash match or a vanilla PostgreSQL restore alone cannot establish a complete recovery point.

## Manifest, custody and decision gates

Record backup ID, approved source alias, UTC start and end, Git revision, PostgreSQL and tool versions, scope, exclusions, encryption, certificate fingerprint, encrypted archive SHA-256, completion, integrity and restore status, backup/recovery owners, approved target, accepted downtime and data loss, retention and disposal date. Keep this record private and free of credentials, tokens, connection strings, account mappings or rows. Dispose only of the identified archives and rehearsal resources under the approved encrypted-volume policy.

| Operation | Required approval | Scope and impact |
| --- | --- | --- |
| Existing Loans secret and probe | Access to one approved secret reference and the read-only runtime test | No hosted change or export. The operator runs the probe. |
| Loans rotation if retrieval fails | Separate owner or authorized role-admin approval after checking consumers | Change only the runtime password. Coordinate affected consumers and pool recycling. |
| Logical export | Owner approves existing export login, source, window, included application and Auth data, and recovery recipient | Sensitive export with read locks. No hosted schema or record changes. |
| Backup custody | Owner approves local encrypted destination, restricted ACLs, separate key custody, retention and disposal | Persistent ciphertext on approved storage only. |
| Rehearsal | Owner approves data handling and named isolated targets | Isolated writes only. No in-place hosted restore. Document exclusions. |
| Six migrations | Separate approval after Loans and recovery gates | Use the exact reviewed migration order and stop gates in the handover. |

The technical operator can execute the scoped export and run archive and restore verification after authorization. The owner confirms existing privileges, credential access, project recovery capabilities, data handling and final sign-off.

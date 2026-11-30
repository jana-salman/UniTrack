# UniTrack image publishing (Step 4B)

## When existing packages allow anonymous access

GitHub documents that a public package cannot be made private again. The publisher intentionally stops when anonymous access is possible. Preserve existing package names, tags, and digest references while the owner reviews the release path. See [GitHub's package visibility documentation](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).

The historical Step 4C.1 backend digests stay in the committed overlay and [release record](../scripts/releases/step4c1.json). A private release uses a separate JSON record after all four publish jobs succeed. The deployment command renders the approved private image references into its generated overlay. Keep the previous generated overlay and cached images for rollback.

The `validate` job runs workspace tests, linting, type checks, and production
builds. Pull requests and pushes to `main` run validation only. The four publish jobs require successful validation, a manual dispatch on `main` in `jana-salman/UniTrack`, and a repository variable matching the exact run SHA.

Each publishing job checks out the validated commit, builds its existing
Dockerfile target for `linux/amd64`, and checks the loaded image before signing
in to GHCR. The runtime check verifies non-root execution, checks for local
credential artifacts, and requires HTTP 200 from `/health` with networking
disabled. This is a process health check. Database and Auth availability are
outside the scope of the check.

| Package | Tag format | Purpose |
| --- | --- | --- |
| `ghcr.io/jana-salman/unitrack-private-web` | `ci-test-sha-<full-sha>-run-<run-id>-<attempt>` | Non-production compilation and smoke testing |
| `ghcr.io/jana-salman/unitrack-private-users` | `sha-<full-sha>-run-<run-id>-<attempt>` | Users service |
| `ghcr.io/jana-salman/unitrack-private-equipment` | `sha-<full-sha>-run-<run-id>-<attempt>` | Equipment service |
| `ghcr.io/jana-salman/unitrack-private-loans` | `sha-<full-sha>-run-<run-id>-<attempt>` | Loans service |

All images carry the source repository and full commit SHA as OCI labels. The
run ID and attempt number prevent the workflow from reusing a version tag on
a retry. Each publishing job records the `image@sha256:…` reference in the
Actions summary. Use that digest reference for deployments. An individual
image can publish while another job fails, so confirm all four digests before
using a published set.

## Access and the first publication

Publishing uses the repository's short-lived `GITHUB_TOKEN`. Only the
publishing jobs have `packages: write`. The source label links the packages
to the repository. GHCR makes new packages private by default, and the
workflow requires HTTP 401 or 403 from the anonymous token request both before login and after push. All other statuses and transport failures stop the job. An anonymous denial establishes that the probe was denied. The owner must check package existence and visibility in GitHub.

1. Approve creation or use of the four names above and the initial publication of a specific full commit SHA on `main`. Check the publishing account's **Packages** tab for name collisions. If an intended name already exists, verify it is private and owned by the expected account. With separate approval if needed, give the UniTrack repository **Write** under **Manage Actions access** for that package. A successful first push of an unused name creates a private package by default and links it to the publishing repository. See [GitHub's Container registry documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
2. After the reviewed workflow is on `main`, confirm the branch head is the approved SHA. In **Settings → Secrets and variables → Actions → Variables**, create or update the repository variable `UNITRACK_GHCR_APPROVED_SHA` with that SHA. Then manually dispatch **Actions → UniTrack CI → Run workflow** on `main`. Verify the queued run's commit. Keep the variable absent outside an approved publication window and remove it after that run ends. Approve any repeat publication before dispatching or rerunning it.
3. Verify all four jobs succeed, both privacy checks pass, and each job records the full digest. Check that all four packages show **Private** in GitHub. Grant only approved operators the minimum read access needed. Verify their access to all three backend digests and check the run, revision, OCI source, and digest before creating an approved release record. Do not use a partial publication. If a check fails, leave the existing Minikube release selected and investigate before approving another run.

For a read-only preflight, run the guard from a Bash shell and pass each of the four package names above. This makes an unauthenticated registry request and never invokes a registry push.

```bash
for service in web users equipment loans; do
  bash .github/scripts/assert-private-ghcr.sh "ghcr.io/jana-salman/unitrack-private-${service}" || break
done
```

## Web configuration and later deployment

The Web image is explicitly labeled **non-production** and compiles with a
synthetic `.invalid` Supabase URL and placeholder public key. Next.js embeds
these `NEXT_PUBLIC_*` values at build time. Create a separate Web image with
the approved environment's public Auth URL and publishable key before using
it for login, including isolated Minikube login. Environment variables passed
to an already-built Web container cannot replace the compiled values.

Step 4C must select a deployment target, use compatible service digests,
configure private registry pulls, and supply runtime Secrets and the correct
Web origin separately. Web and Loans should be built from the same source
revision. Roll out Loans before Web so the reservation read is ready for the
dashboard.

The CI baseline remains 979 passing tests and 50 PostgreSQL-dependent tests
skipped when the test database URL is empty. The existing dependency audit
reported 8 moderate and 2 critical findings. Dependency remediation is a
separate task.

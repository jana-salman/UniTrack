# UniTrack image publishing (Step 4B)

## When existing packages allow anonymous access

GitHub documents that a public package cannot be made private again. The publisher intentionally stops when anonymous access is possible. Preserve existing package names, tags, and digest references while the owner reviews the release path. See [GitHub's package visibility documentation](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).

The historical Step 4C.1 backend digests stay in the committed overlay and [release record](../scripts/releases/step4c1.json). Run [46443132076](https://github.com/jana-salman/UniTrack/actions/runs/46443132076) passed its first anonymous probe, pushed all four images, and failed its post-push probe. GitHub marks those four unitrack-private packages as Public. Leave that family out of future releases. A denial on an unused name and denial on an existing private package look the same to the token probe. The workflow now requires a pre-existing bootstrap manifest before an application push.

The `validate` job runs workspace tests, linting, type checks, and production
builds. Pull requests and pushes to `main` run validation only. The four publish jobs require successful validation, a manual dispatch on `main` in `jana-salman/UniTrack`, the exact approved SHA, and package prefix and bootstrap digest repository variables.

Each publishing job checks out the validated commit, builds its existing
Dockerfile target for `linux/amd64`, and checks the loaded image before signing
in to GHCR. The runtime check verifies non-root execution, checks for local
credential artifacts, and requires HTTP 200 from `/health` with networking
disabled. This is a process health check. Database and Auth availability are
outside the scope of the check.

| Package | Tag format | Purpose |
| --- | --- | --- |
| `ghcr.io/jana-salman/<approved-prefix>-web` | `ci-test-sha-<full-sha>-run-<run-id>-<attempt>` | Non-production compilation and smoke testing |
| `ghcr.io/jana-salman/<approved-prefix>-users` | `sha-<full-sha>-run-<run-id>-<attempt>` | Users service |
| `ghcr.io/jana-salman/<approved-prefix>-equipment` | `sha-<full-sha>-run-<run-id>-<attempt>` | Equipment service |
| `ghcr.io/jana-salman/<approved-prefix>-loans` | `sha-<full-sha>-run-<run-id>-<attempt>` | Loans service |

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
workflow requires HTTP 401 or 403 from the anonymous token request both before login and after push. All other statuses and transport failures stop the job. After login and before the application push, the job repeats the anonymous check and verifies that the approved bootstrap digest already exists in that exact package using its publishing credentials.

1. As the package owner, check your authenticated **Packages** inventory, including private packages, before approving four fresh names. Use a common prefix of `unitrack-ghcr-` followed by 1–20 lowercase ASCII letters or digits. Public lookups cannot establish name availability. Approve creation of the four names and a harmless bootstrap push separately from application publication.
2. From an empty build context, build a single scratch image containing only a public marker file. After approval, tag and push that same image under each new name with a `privacy-bootstrap` tag. Record the common manifest digest with authenticated registry metadata. There is no application data in this first push. GitHub documents private as the first-push default. Inspect each **Package settings** page and confirm **Private** explicitly. If any package is Public, stop and leave it untouched. Public packages cannot be converted back. See [GitHub's Container registry documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).
3. After approval, give `jana-salman/UniTrack` **Write** under each private package’s **Manage Actions access** and grant read access only to approved operators. Repository linking and permission inheritance affect access. They do not set package visibility. Verify that anonymous access is denied and the exact bootstrap digest is accessible with authorized credentials in all four packages.
4. Approve a new reviewed full SHA on `main` that contains this workflow. In **Settings → Secrets and variables → Actions → Variables** set `UNITRACK_GHCR_PACKAGE_PREFIX`, `UNITRACK_GHCR_BOOTSTRAP_DIGEST` (full `sha256:...`), and `UNITRACK_GHCR_APPROVED_SHA`. Manually dispatch **Actions → UniTrack CI → Run workflow** on `main` and verify the queued SHA. Remove the approved SHA when the run ends and approve any retry separately.
5. Verify all four jobs succeed, all four packages remain Private, and each job records its digest. Verify operator read access and the OCI revision and source before approving a separate Minikube release file. Leave the existing Minikube release selected until that approval.

For a read-only preflight, run the guard from a Bash shell and pass each of the four package names above. This makes an unauthenticated registry request and never invokes a registry push.

```bash
for service in web users equipment loans; do
  bash .github/scripts/assert-private-ghcr.sh "ghcr.io/jana-salman/${APPROVED_PREFIX}-${service}" || break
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

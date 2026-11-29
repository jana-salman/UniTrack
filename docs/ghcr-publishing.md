# UniTrack image publishing (Step 4B)

The `validate` job runs workspace tests, linting, type checks, and production
builds. On a push to `main` in `jana-salman/UniTrack`, a successful validation
starts the four `publish` jobs for that commit. Pull requests and manual runs
get validation only.

Each publishing job checks out the validated commit, builds its existing
Dockerfile target for `linux/amd64`, and checks the loaded image before signing
in to GHCR. The runtime check verifies non-root execution, checks for local
credential artifacts, and requires HTTP 200 from `/health` with networking
disabled. This is a process health check. Database and Auth availability are
outside the scope of the check.

| Package | Tag format | Purpose |
| --- | --- | --- |
| `ghcr.io/jana-salman/unitrack-web` | `ci-test-sha-<full-sha>-run-<run-id>-<attempt>` | Non-production compilation and smoke testing |
| `ghcr.io/jana-salman/unitrack-users` | `sha-<full-sha>-run-<run-id>-<attempt>` | Users service |
| `ghcr.io/jana-salman/unitrack-equipment` | `sha-<full-sha>-run-<run-id>-<attempt>` | Equipment service |
| `ghcr.io/jana-salman/unitrack-loans` | `sha-<full-sha>-run-<run-id>-<attempt>` | Loans service |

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
publishing job stops if the target package allows anonymous pulls. For a
pre-existing private package, check that UniTrack has write access in the
package's GitHub Actions access settings before the first run.

Review the workflow in a pull request and confirm that only validation runs
there. After an authorized merge, the resulting push to `main` is the first
publication test. Verify that validation passes, all four publishing jobs
succeed, each digest is recorded, and the new packages are private in GitHub.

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

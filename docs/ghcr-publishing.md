# UniTrack image publishing

UniTrack uses the existing public packages under ghcr.io/jana-salman: unitrack-web, unitrack-users, unitrack-equipment, and unitrack-loans. Public images can be downloaded by anyone. Application credentials, test account records, database data, and local configuration belong outside these images. Confirm any course requirements before approving a public release.

## Review and publish

PRs and pushes to main run workspace tests, lint, type checks, and all four application builds. PR validation also builds, smoke-tests, and scans the four Docker targets without registry credentials or a push. Publishing requires a manual UniTrack CI dispatch on main and UNITRACK_GHCR_APPROVED_SHA set to the exact reviewed commit. Approval remains a separate step from merging.

Each publisher builds the selected Dockerfile target, checks its detached source commit and OCI labels, and runs the existing offline runtime smoke check. Before registry login it saves the exact build and scans its image configuration and every filesystem layer, including files that later layers remove. An unreadable archive or a potential credential blocks publishing. This detection covers common credential formats and paths. Review anything sensitive or confidential in the context and build output separately.

The scanner recognizes the pinned Debian GnuTLS binary at its exact path, size, and hash. Its embedded private-key blocks match the published GnuTLS self-test vectors. The scanner also recognizes the exact bundled npm config path when the entry is an empty regular file. A changed base can require a new security review.

Keep publication disabled until the existing images have been reviewed and any findings resolved. After approval, set UNITRACK_GHCR_APPROVED_SHA under **Settings ? Secrets and variables ? Actions ? Variables** and manually dispatch **Actions ? UniTrack CI** on main. Confirm the queued SHA. Publish jobs alone receive packages: write and use the repository GITHUB_TOKEN. Verify continuing write access for the repository in the settings for the four existing packages. Remove the approval variable when the run finishes.

| Image | Tag pattern |
| --- | --- |
| unitrack-web | ci-test-sha-<full-sha>-run-<run-id>-<attempt> |
| unitrack-users, unitrack-equipment, unitrack-loans | sha-<full-sha>-run-<run-id>-<attempt> |

The job summaries record the registry digests. Require all four successful jobs and audits before using a release. Verify the backend digest references against the run and expected OCI metadata. The published Web image contains synthetic build-time Auth settings for CI. Build the local Web image with the isolated Auth project's public settings for sign-in.

## Deploy separately

Use a separate approved release record for the three exact backend digests. The checked-in historical Minikube images remain available at their original digests. Create a new record only after the approved public publish completes. Follow the [deployment runbook](minikube-deployment-automation.md) for dry run, local approval, retained release overlay, and rollback. The publish job has no Kubernetes access.

For the class demonstration, use the [existing Minikube installation](../k8s/overlays/minikube/README.md) and the [browser and database checklist](pre-sprint-3-readiness.md#class-demonstration).

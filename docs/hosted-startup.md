# Start hosted UniTrack on Windows

Each teammate runs UniTrack on their own Minikube profile and connects to the approved shared Supabase project. The launcher uses namespace `unitrack-hosted` and port 4301. Port 4300 remains available for the separate local fallback.

## Update an existing installation

1. Preserve your working changes. Switch to `main` when safe and run `git pull --ff-only origin main` to get the merged startup fixes. The launcher still runs the approved application revision in the release record, which can be older than your checkout.
2. Coordinate your first Sprint 3 startup with the database owner. Starting or resuming hosted Loans runs an overdue sweep immediately and every minute. It can mark eligible checked-out equipment as overdue and record the status change in the shared database.
3. Start Docker Desktop. Open elevated PowerShell as the same Windows user and run the startup command below.
4. If an update is needed, confirm the hosted prerequisites. The launcher reuses the existing namespace, Secrets, CA, and valid Loans evidence. It takes the publishable key from an environment already configured for the approved hosted project or prompts for it privately to build Web.
5. After the server-side dry run succeeds and the database owner approves the coordinated rollout, type `DEPLOY minikube/unitrack-hosted` when prompted. The launcher uses the [Sprint 3 release record](../scripts/releases/sprint3-final.json) and the existing Users, Equipment, Loans, Web rollout and verification. Open [UniTrack](http://localhost:4301) when the launcher reports all four Ready.

The [approved publish run](https://github.com/jana-salman/UniTrack/actions/runs/46865069900) contains the three backend images and a CI-only Web image built with synthetic Auth settings. The launcher pulls the pinned backend digests and builds Web locally from the same source revision using the approved public Auth configuration. These steps need no database migration.

If the upgrade fails after an image changes, the deployer attempts to restore the previous verified images in reverse order. Check the local `deployment.json` status and rollback entries before retrying. The [deployment runbook](hosted-supabase-kubernetes-integration.md#dry-run-prepare-and-deploy) covers recovery and the separate port 4300 fallback.

## First launch

1. On an x64 Windows laptop, start Docker Desktop with its WSL 2 Linux engine and containerd image store. Put Git, Node.js, `kubectl`, Minikube, `curl.exe`, and `tar` on PATH. The Windows system drive and the drive containing Docker Desktop's `docker_data.vhdx` must be fully encrypted with BitLocker Protection On.
2. From the UniTrack checkout, open elevated PowerShell as the same Windows user who runs Docker Desktop. Turn off transcription. Make sure your local `origin/main` contains the approved source revision. Use `kubectl config use-context minikube` if a different context is selected. The launcher starts the profile when needed and preserves a different current context.
3. Run the startup command below. For missing configuration, type `PROVISION minikube/unitrack-hosted` after owner approval. Select the approved `prod-ca-2021.crt` and enter the requested **raw runtime passwords** at the hidden prompts. The launcher reuses existing Secrets and generates a separate internal JWT secret if needed. Keep credentials in the approved vault and out of chat, files, Git, and command arguments.
4. Confirm **Session pooler** on port 5432 in the original Supabase project's Connect panel, then confirm it in the launcher. The launcher runs the reviewed read-only Loans probe twice with TLS hostname verification and the password from this laptop's actual Loans Secret. It stores only metadata binding the evidence to this namespace and the Secret and CA versions. Changes to that binding require fresh evidence.
5. For a new preparation, confirm `CONFIRM HOSTED DATABASE PREREQUISITES` only if the owner has cleared the shared database for deployment. Enter the approved Supabase **publishable** key when requested and confirm `PREPARE minikube/unitrack-hosted` only with approval. Separately confirm `APPROVE WORKLOAD DEPLOYMENT minikube/unitrack-hosted` before creating missing workloads. The launcher reuses the audited release and existing bootstrap procedure. After all four services are Ready, open http://localhost:4301.

## Startup and shutdown

Run this from the repository root in elevated PowerShell. Later launches reuse healthy workloads, images, and valid Loans evidence. The launcher establishes or reuses the localhost-only port-forward.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-unitrack.ps1
~~~

Close the launcher-owned port-forward with the command below. Hosted Pods, Minikube, and separately started forwards stay running. Use Ctrl+C in the terminal that started a separate forward to close it.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-unitrack.ps1 -Stop
~~~

If localhost:4301 stops responding while Minikube and hosted Web are running, use `-ForwardOnly` from the repository root with the `minikube` context selected. This checks the existing `unitrack-hosted` target and restores localhost access without building images, updating workloads, or running the GitHub release preflight. The launcher saves forwarding errors to `%LOCALAPPDATA%\UniTrack\startup\port-forward.stderr.log`.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-unitrack.ps1 -ForwardOnly
~~~

## Hosted Web build stalls during optimization

On the affected Windows laptop, BuildKit reused an npm layer after npm skipped the locked `@tailwindcss/oxide-linux-x64-gnu` optional dependency. At `Creating an optimized production build`, Tailwind 4.3.4 fell back to its WebAssembly loader. The live compiler stack confirmed it was stuck in the [Tailwind WASI initialization bug](https://github.com/tailwindlabs/tailwindcss/pull/20667), using one CPU core until the build was stopped. The failed attempt ended before any Deployment was updated.

The launcher now generates a hosted Web recipe that runs `npm ci --include=optional` and loads the locked native binary before starting Next.js. The changed install command refreshes the stale dependency layer. If the native package is still missing or cannot load, the build fails during dependency installation. The approved source revision and lockfile are unchanged. The successful retry compiled Web and finished the Docker build in about four minutes, including the fresh npm install.

If a build was started with an older launcher, let that attempt exit before retrying with the updated script. If all four workloads are already Ready and only browser access needs recovery, use `-ForwardOnly`.

## GitHub API rate limits

The launcher verifies the approved release against GitHub Actions. Requests are anonymous by default. If GitHub rate-limits them, the launcher reports the next retry time in UTC when GitHub provides one. Either wait until that time or use a short-lived fine-grained GitHub personal access token scoped to `jana-salman/UniTrack` with **Actions: Read**. You can create it in GitHub settings. GitHub CLI is optional.

In the elevated PowerShell used for startup, with transcription off, run this from the repository root. Paste the token at the hidden prompt. The environment variable is removed when the launcher exits.

~~~powershell
$entry = Read-Host 'GitHub token' -AsSecureString
try {
    $env:UNITRACK_GITHUB_TOKEN = [Net.NetworkCredential]::new('', $entry).Password
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-unitrack.ps1
} finally {
    Remove-Item Env:UNITRACK_GITHUB_TOKEN -ErrorAction SilentlyContinue
    $entry.Dispose()
}
~~~

## Shared database

Use read-only checks for routine startup. Before making reservations, handovers, returns, or equipment updates, coordinate an owner-approved demo item, accounts, slot, and record retention with the team. Assign each simultaneous tester a distinct item and slot. Preserve existing demo reservations and history unless the owner separately approves a change.

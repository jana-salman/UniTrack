# Start hosted UniTrack on Windows

Each teammate runs UniTrack on their own Minikube profile and connects to the approved shared Supabase project. The launcher uses namespace `unitrack-hosted` and port 4301. Port 4300 remains available for the separate local fallback.

## First launch

1. On an x64 Windows laptop, start Docker Desktop with its WSL 2 Linux engine and containerd image store. Put Git, Node.js, `kubectl`, and Minikube on PATH. The Windows system drive and the drive containing Docker Desktop's `docker_data.vhdx` must be fully encrypted with BitLocker Protection On.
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

## ZZ's next step

Run the startup command from elevated PowerShell. The launcher reuses ZZ's existing namespace, CA ConfigMap, and four Secrets. Confirm the pooler mode, supply the publishable key when asked, and use the separate preparation and workload gates. No runtime password re-entry or database migration is needed.

## Shared database

Use read-only checks for routine startup. Before making reservations, handovers, returns, or equipment updates, coordinate an owner-approved demo item, accounts, slot, and record retention with the team. Assign each simultaneous tester a distinct item and slot. Preserve existing demo reservations and history unless the owner separately approves a change.

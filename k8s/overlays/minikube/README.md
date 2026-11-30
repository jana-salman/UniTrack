# UniTrack Minikube runtime configuration

For operator-controlled local rollouts, see the [Step 4C.2 automation runbook](../../../docs/minikube-deployment-automation.md). The manual procedure below remains available for setup and recovery.

This overlay pins Users, Equipment, and Loans to the historical GHCR digests
listed in `kustomization.yaml` for the `unitrack` namespace. These images came
from source revision `6fd621a08dd1aa2d7226afb254410fe4d3853ccd` in
[Actions run 46289628030](https://github.com/jana-salman/UniTrack/actions/runs/46289628030).
Build `unitrack-web:local-auth-step4c` from the same revision for compatible
service contracts. The published GHCR Web image is for CI smoke tests and
contains synthetic Auth settings.

Before deployment, verify that the disposable PostgreSQL database, the
required Secrets, and the separate unlinked local Auth service are healthy.
Confirm the two synthetic Auth users still match the active test profiles.

## Configuration and startup

The base generates `unitrack-service-urls` with the stable same-namespace
Service origins. The overlay generates `unitrack-minikube-config` with the
allowed Web email domains and the Loans session-affinity acknowledgement.
Kustomize appends a content hash to each generated ConfigMap's name and updates
the `configMapKeyRef` references in the Pod templates. Containers receive the
selected keys as environment variables at startup.

Step 3B verified `LOANS_DATABASE_SESSION_AFFINITY=confirmed` for the direct
connection to the disposable Docker database through
`host.minikube.internal:55433`. Reverify the connection mode and advisory lock
behavior if the database endpoint changes. Return holds a PostgreSQL session
advisory lock across commits. A transaction-mode pooler cannot provide the
required session continuity.

The following Secrets must be provisioned separately in namespace `unitrack`
through an approved local secret-handling method.

| Secret name | Required key | Workloads | Purpose |
| --- | --- | --- | --- |
| `unitrack-internal-auth` | `INTERNAL_JWT_SECRET` | Web, Users, Equipment, Loans | Shared signing and verification of internal request tokens |
| `unitrack-users-db` | `DATABASE_URL` | Users | Restricted Users database login |
| `unitrack-equipment-db` | `DATABASE_URL` | Equipment | Restricted Equipment database login |
| `unitrack-loans-db` | `DATABASE_URL` | Loans | Restricted Loans database login with session affinity |

Each `secretKeyRef` is required. Kubernetes cannot start the corresponding
container if the Secret or key is missing. A present key can still contain an
empty or invalid value. The application rejects empty signing and database
configuration, and the operator must verify the approved values before rollout.
Keep credentials out of Git, build arguments, command history, and printed
manifests. Web uses Supabase's public URL and publishable key and has no
`DATABASE_URL`.

## Load the pinned backends

The SHA-256 after `@` identifies the exact registry manifest even if a tag
moves. Copy each `newName` and `digest` from `kustomization.yaml` and join
them with `@` to form the image reference.

A Kubernetes image-pull Secret lets the kubelet authenticate to the registry.
It requires a minimally scoped read credential in the namespace and a pull
policy that allows registry access. This single-node Minikube overlay uses
workstation pulls with existing approved GHCR read access and preloads the
images into containerd. It keeps `imagePullPolicy: Never` and needs no
registry credential in Kubernetes. Repeat the preload if the node is replaced
or the images are evicted.

Use an already authorized workstation credential store or a per-request
Docker Engine authorization in memory. If an approved read-only credential
has been provisioned, `docker login ghcr.io --username <user> --password-stdin`
can receive it from a secure input process. Keep tokens out of command
arguments, logs, and Git. Stop if authorized pull access is unavailable.

Run the following for each backend using its exact reference. These commands
use Docker Desktop's containerd image store and Minikube's containerd runtime.
The archive must keep the registry digest. Verify that CRI, the interface
Kubernetes uses to find images on the node, can resolve that exact reference.

```powershell
$ref = '<newName>@<digest>'
$name, $digest = $ref -split '@', 2
$archive = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-' + [guid]::NewGuid() + '.tar')
$nodeArchive = '/tmp/' + (Split-Path -Leaf $archive)

try {
  docker --context desktop-linux pull --platform linux/amd64 $ref
  if ($LASTEXITCODE -ne 0) { throw 'Digest pull failed.' }
  docker --context desktop-linux image save --output $archive $ref
  if ($LASTEXITCODE -ne 0) { throw 'Image export failed.' }
  $index = tar -xOf $archive index.json | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $digest -notin $index.manifests.digest) {
    throw 'Export did not preserve the manifest digest.'
  }
  try {
    minikube -p minikube cp $archive "minikube:$nodeArchive"
    if ($LASTEXITCODE -ne 0) { throw 'Image transfer failed.' }
    minikube -p minikube ssh -- "sudo ctr -n k8s.io images import --local --platform linux/amd64 --digests --base-name $name $nodeArchive"
    if ($LASTEXITCODE -ne 0) { throw 'Image import failed.' }
    $image = minikube -p minikube ssh -- "sudo crictl inspecti $ref" | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $ref -notin $image.status.repoDigests) {
      throw 'Kubernetes runtime could not resolve the exact digest.'
    }
  } finally {
    minikube -p minikube ssh -- "sudo rm -f -- $nodeArchive"
  }
} finally {
  if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive }
}
```

## Build Web for isolated local Auth

Start with a healthy, unlinked local Supabase Auth project outside this
repository. Verify the local gateway is reachable from Minikube and that the
publishable key belongs to that same local project. Supply the publishable key
through `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the build process environment.
If using the Supabase CLI to retrieve it, capture the status output privately
and extract only the publishable key. CLI status can also contain credentials.

Use the source revision above and the local gateway route verified with Docker
Desktop and Minikube. Next.js embeds the named public settings at build time.
`local-auth-step4c` is a local-only tag. Rebuild it on another computer with
that computer's isolated Auth publishable key. Keep Supabase admin keys,
database credentials, and the internal JWT signing secret out of the build.

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://host.minikube.internal:54321'
if ([string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)) {
  throw 'The local Supabase publishable key is required.'
}

docker --context desktop-linux build --platform linux/amd64 --target web `
  --build-arg NEXT_PUBLIC_SUPABASE_URL `
  --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY `
  --tag unitrack-web:local-auth-step4c .
if ($LASTEXITCODE -ne 0) { throw 'Web image build failed.' }

minikube -p minikube image load unitrack-web:local-auth-step4c --daemon --pull=false
if ($LASTEXITCODE -ne 0) { throw 'Minikube image import failed.' }
```

Use a fresh local tag and update the overlay to match when replacing an existing
test image. Keep the previous image available for rollback.

From the repository root, the following validation renders the overlay and asks
the local API server to validate it without persisting resources. A successful
dry run validates the manifests. The kubelet resolves Secret and ConfigMap
references later, when it prepares a container.

```powershell
if ((kubectl config current-context).Trim() -ne 'minikube') {
  throw 'Select the Minikube context before continuing.'
}
kubectl kustomize k8s/overlays/minikube
kubectl --context=minikube apply --dry-run=server --validate=strict -k k8s/overlays/minikube
```

Record the current image, revision, and Pod identity for each Deployment.
Confirm the overlay changes only the four Deployment image fields. On Windows
without `diff` on PATH, make GNU `diff.exe` available for the shell. Git for
Windows normally provides it under `C:\Program Files\Git\usr\bin`.

On an existing healthy installation, roll out one image at a time in the
order Users, Equipment, Loans, Web. Use the exact image from the rendered
overlay. The following example extracts and applies just the Users
Deployment. Verify the result before repeating with the next name.

```powershell
$app = 'users'
$rendered = kubectl kustomize k8s/overlays/minikube
if ($LASTEXITCODE -ne 0) { throw 'Overlay rendering failed.' }
$deploymentYaml = @(($rendered -join "`n") -split '(?m)^---\s*\n' | Where-Object {
  $_ -match '(?m)^kind: Deployment$' -and $_ -match "(?m)^  name: $app$"
})
if ($deploymentYaml.Count -ne 1) { throw 'Expected one rendered Deployment.' }
$deploymentYaml | kubectl --context=minikube -n unitrack apply --validate=strict -f -
if ($LASTEXITCODE -ne 0) { throw 'Deployment apply failed.' }
kubectl --context=minikube -n unitrack rollout status "deployment/$app" --timeout=120s
if ($LASTEXITCODE -ne 0) { throw 'Deployment rollout failed.' }
kubectl --context=minikube -n unitrack get pods -l "app.kubernetes.io/name=$app" -o wide
```

Check readiness, HTTP `/health`, the actual container image, restarts, and
warning events before moving to the next Deployment. Run
`kubectl --context=minikube diff -k k8s/overlays/minikube` to confirm the final
cluster matches the overlay. On a fresh installation, provision the required
Secrets separately before applying the complete overlay.

On failure, stop the rollout and restore any affected Deployment with
`kubectl --context=minikube -n unitrack rollout undo deployment/<name> --to-revision=<previous>`.
Restore in reverse order if several images must be rolled back. Wait for
readiness and verify health and the previous image. Restore the previous
image entries in the overlay before applying it again. Keep the previous
images cached until the rollback window closes.

For browser verification, port-forward the Web Service with
`kubectl --context=minikube -n unitrack port-forward service/web 4300:3000`
and open `http://localhost:4300`. The Web Pod's server-side
`PUBLIC_WEB_ORIGIN` must match this exact origin for reservation, handover,
handover recovery, and return writes. If the local port changes, update the
Web environment value in `runtime-env.yaml` to match before testing writes.
The browser sends the login form to Web.
The Web server reaches Supabase Auth and uses the Users service to check that
the authenticated UUID and email match an active UniTrack profile. Use synthetic
accounts from the isolated Auth project with emails under `mail.aub.edu` or
`aub.edu.lb`. Verify the role dashboard, reload the page, then sign out and
confirm that protected routes redirect to login.

Check that the Student can load the catalogue and sees only their own
reservations in My Reservations. Use an eligible disposable item to reserve
for today. Wait for the pickup window to open, sign in as the Lab Assistant
for that lab, complete handover, and mark the item returned in good condition.
Verify the reservation is fulfilled, the loan has a return timestamp, and
the item's status history shows `available` → `checked_out` → `available`.
Verify the wrong role is denied on protected operations.

Step 4B validation reported eight moderate and two critical dependency audit
findings. Dependency upgrades are outside this deployment step.

## Rollout and readiness

`/health` stays configuration-free and serves startup and liveness probes.
Web also uses it for process readiness. The three backends have a separate
readiness probe in `backend-readiness.yaml` that uses the injected database
URL and runs a bounded `SELECT 1`. A failed probe removes that Pod from Service
traffic without restarting it. Rolling updates allow one extra Pod, zero
unavailable replicas, and wait for the replacement to stay ready for five
seconds before considering it available.

Required Secret keys are an initial configuration gate. Use the following
checks to validate more than connection readiness in an approved test
environment.

| Application | Dependency checks to design and verify |
| --- | --- |
| Web | Validate the build-time Supabase project settings, allowed domains, signing configuration and internal URLs. Verify a test account through Supabase Auth and the gateway's signed Users lookup. Check Equipment and Loans through the workflows that need them. |
| Users | Validate signing configuration and use the restricted Users connection for a bounded, read-only database check. Separately verify access to the expected profiles and labs data. |
| Equipment | Validate signing configuration and use the restricted Equipment connection for a bounded, read-only database check. Separately verify access to the catalogue, items and kits schema. |
| Loans | Validate signing and downstream URL configuration. Verify the direct or session-pooled connection mode and run a bounded, read-only check with the restricted Loans connection. Exercise Users and Equipment through the reservation, handover and return workflows. |

A database probe such as `SELECT 1` can check connectivity. It cannot prove
schema compatibility, workflow permissions, or session affinity. Keep
repeated probes cheap and bounded, and keep the actual workflow tests separate
from traffic-admission checks.

# UniTrack local Minikube deployment automation

Step 4C.2 automates image-only updates to an existing healthy UniTrack installation on **local Minikube**. The only supported Kubernetes target is context **minikube**, namespace **unitrack**, with a single Ready Linux amd64 node running containerd. CI validates and publishes to GHCR on main. An operator runs this script from their workstation to select, verify, and deploy a release. See the [CI publishing guide](ghcr-publishing.md) and [Minikube setup and manual recovery guide](../k8s/overlays/minikube/README.md).

## Prepare the workstation

- Use Windows PowerShell 5.1 or PowerShell 7, Git, kubectl with bundled Kustomize, Minikube, Docker with Buildx, curl, and tar. Bring the local Minikube profile and the healthy, already provisioned UniTrack installation up using the Minikube setup guide.
- Use a local Linux Docker daemon with the containerd image store enabled. The default Docker context is desktop-linux. Use the DockerContext parameter for another suitable local context. Docker must be able to build linux/amd64 images, and the workstation needs access to GitHub Actions, GHCR, and the existing Dockerfile's public dependencies.
- The Kubernetes identity needs access to the namespace and node, Deployments, ReplicaSets, Pods, events, Pod exec, and both server-side dry run and patch operations on the four Deployments. The existing Secrets and hashed ConfigMaps must already be present and the database readiness probes must be healthy.
- Keep the disposable PostgreSQL service and the unlinked local Supabase Auth project running. Before any rollout, ensure the Web runtime PUBLIC_WEB_ORIGIN matches your browser URL exactly and keep the existing approved email-domain policy. If the origin differs from the tracked overlay, reflect the existing local setting in runtime-env.yaml before running. Keep credentials in the existing Secret references.
- Keep the previous four images cached throughout deployment and rollback verification. Avoid concurrent manual deployments, configuration changes, cluster rebuilds, or image pruning.

Authenticate Docker to private GHCR with an already authorized workstation credential store. For a provisioned read-only credential with package access, use Docker login with standard input. This example prompts securely and uses the default Docker context.

~~~powershell
$ghcr = Get-Credential -Message 'Enter your approved read-only GHCR credential'
try {
    $ghcr.GetNetworkCredential().Password | docker --context desktop-linux login ghcr.io --username $ghcr.UserName --password-stdin
    if ($LASTEXITCODE -ne 0) { throw 'GHCR login failed.' }
} finally { Remove-Variable ghcr }
~~~

GHCR credentials stay in the workstation's Docker credential store. Availability checks use registry manifest and image configuration metadata. Apply pulls only the three approved backend digests. Kubernetes uses imagePullPolicy Never with local images and needs no GHCR pull secret.

Configure public Auth inputs for the current PowerShell process.

~~~powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://<local-Auth-host-visible-from-Minikube>:<port>'
$publishable = Read-Host 'Local Supabase publishable key (or legacy anon key)' -AsSecureString
try {
    $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = [Net.NetworkCredential]::new('', $publishable).Password
} finally { Remove-Variable publishable }
~~~

Use the public key that belongs to the isolated Auth origin. The Web server reaches Auth from inside the Pod. The browser opens the locally forwarded Web Service. The preflight checks the Pod-to-Auth HTTP route, including a reachable gateway that requires authentication for its health endpoint. It cannot establish that the key is valid for the project or that sign-in and redirects work. Next.js embeds both build arguments. Runtime environment changes cannot replace them. Supply only these public inputs through the build environment.

## Select and verify a release

The default approval record in [step4c1.json](../scripts/releases/step4c1.json) selects PR #35's three backend digests from revision 6fd621a08dd1aa2d7226afb254410fe4d3853ccd, [Actions run 46289628030, attempt 1](https://github.com/jana-salman/UniTrack/actions/runs/46289628030). This record remains valid at its original public-package pins. For a future private release, review the successful approved manual dispatch on main, confirm all four private publish jobs succeeded, and copy the exact three backend digest references. Use a separate approval file, following this format.

~~~json
{
  "revision": "<full 40-character source SHA>",
  "runId": "<Actions run ID>",
  "attempt": 1,
  "images": {
    "users": "ghcr.io/jana-salman/<approved-prefix>-users@sha256:<64 lowercase hexadecimal characters>",
    "equipment": "ghcr.io/jana-salman/<approved-prefix>-equipment@sha256:<64 lowercase hexadecimal characters>",
    "loans": "ghcr.io/jana-salman/<approved-prefix>-loans@sha256:<64 lowercase hexadecimal characters>"
  }
}
~~~

Fetch origin/main first. The script verifies local Git ancestry and queries GitHub for the specific successful run attempt and validation and publishing jobs. New releases must use one owner-approved private package family whose prefix starts with unitrack-ghcr-. The workflow job names must identify that same family. The script requires anonymous access to be denied and compares each CI version tag digest with the corresponding approved immutable reference. It then reads the immutable image's OCI source, revision, target, OS, and architecture metadata directly from GHCR. Apply verifies the pulled image again and checks that the archive and Minikube CRI resolve the expected identity. A missing, deleted, or moved tag fails preflight. This provenance check relies on GitHub Actions metadata, the reviewed run summaries, and trusted GHCR package writers. The workflow does not publish a signed digest attestation. A version tag serves as a metadata cross-check and is never used for a pull or a Kubernetes update.

## Run dry run and Apply

From the repository root in a session that can run trusted local PowerShell scripts:

~~~powershell
git fetch origin main
kubectl config use-context minikube
.\scripts\deploy-minikube.ps1
# For a later explicitly approved release:
.\scripts\deploy-minikube.ps1 -ReleasePath '<path-to-approved-release.json>'
~~~

Dry run renders a temporary Kustomize overlay and validates the four Deployments and the exact image-only patches with server dry run. It checks the target profile, approved provenance, Web inputs and reachability, and readiness and availability of the existing rollback images. It does not pull or import images, build Web, or persist Kubernetes or repository changes. The displayed Web tag is reserved for that invocation. Apply generates its own tag.

On an authorized **local** environment, repeat with Apply and confirm the displayed context, namespace, revision, and digests. Type the exact authorization phrase prompted by the script.

~~~powershell
.\scripts\deploy-minikube.ps1 -Apply -ReleasePath '.\scripts\releases\step4c1.json'
~~~

The script exports each backend image by digest and checks the archive's OCI index before import into Minikube's containerd store. It archives the approved Git revision into a clean build context, builds the existing Web target with your public Auth inputs, and runs the existing offline runtime check before loading the uniquely tagged Web image. After verifying all loaded and rollback images, it updates Users, Equipment, Loans, then Web. A service already pinned to the selected image is verified without a redundant patch. The Kustomize candidate must match the live Deployment spec beyond the image. A compare-and-swap patch checks Deployment UID, resource version, and previous image. Each step waits for rollout completion, checks Deployment conditions and replica counts, verifies the active ReplicaSet and Ready Pods, checks the runtime image ID and restarts, and calls /health on every active Pod. The report records Kubernetes warning summaries for diagnosis, including outgoing Pod and transient startup warnings. The verified Deployment and Pod state and health checks determine success. Existing backend readiness probes continue checking database access. A failed verification stops the rollout.

Apply prints its report directory, by default under the workstation's temporary directory in unitrack-deployments. Retain deployment.json, rendered.yaml, and the copied k8s tree. Treat an overlay as current only when its report status is deployed. Use that successful run's k8s/overlays/minikube for later reconciliation, because the repository's historical overlay still has the Step 4C.1 pins.

~~~powershell
$run = '<printed-report-directory>'
Get-Content (Join-Path $run 'deployment.json')
kubectl --context=minikube -n unitrack get deployments -o custom-columns='NAME:.metadata.name,IMAGE:.spec.template.spec.containers[0].image'
kubectl --context=minikube -n unitrack get pods -o custom-columns='NAME:.metadata.name,READY:.status.containerStatuses[0].ready,IMAGEID:.status.containerStatuses[0].imageID'
kubectl --context=minikube -n unitrack diff -k (Join-Path $run 'k8s/overlays/minikube')
# Repeat for each selected backend reference; compare the CRI ID and repoDigests with the report.
minikube -p minikube ssh -- 'sudo crictl inspecti <approved-backend-digest-reference>'
~~~

kubectl diff exits 0 for no differences and 1 for a diff. On Windows use a compatible local diff utility as described in the Minikube setup guide. Keep the artifact and previous images available if the temporary directory is subject to cleanup. Reports include release references, revision and runtime identifiers, verification results, and curated failure messages. Native command output, environment values, raw event messages and Secret data are excluded.

## Recovery

Before Apply, the script captures Deployment specs in memory and records the previous image, replica count, UID, generation, rollout revision and runtime image ID in the report. On a rollout error, it considers every attempted patch, including a patch with an ambiguous response, and restores affected services in reverse order. It uses the captured image and only patches when the live Deployment still has the expected identity and spec. It verifies the restored Pods, image identity and /health before marking the rollback successful. It does not rely on retained ReplicaSets or undo by revision.

A report marked rolled-back means the attempted changes were verified as restored. A report marked rollback-incomplete lists the failed verification and any services that were restored. A report left in rolling-out or preloading after process loss requires inspection before another attempt. Recovery can fail if the API, node, prior image, database or other dependency disappears, if another operator changes the target, or if the process or workstation stops. Image imports and build caches may remain after failure. Mixed versions can briefly run during forward or reverse rolling updates. For incomplete recovery, use deployment.json and the [manual recovery procedure](../k8s/overlays/minikube/README.md) to compare live state with each recorded previous image and UID. Retain and reconcile the last known-good overlay only after verifying the restored state.

## Verification for JS

1. From this branch, run the offline PowerShell suite. It uses real Git and Kustomize for release rendering and local source archives, with simulated CI, registry, Docker builds, and Kubernetes operations.

   ~~~powershell
   .\scripts\test-deploy-minikube.ps1
   kubectl kustomize k8s/overlays/minikube
   ~~~

2. On the existing isolated Step 4C.1 installation, verify disposable PostgreSQL, local Auth, required Secrets, and previous image availability. Run the default dry run and confirm it succeeds without changing the Deployment images or rollout revisions.
3. Run the authorized Apply above and verify the recorded digests, the local Web image ID, rollout results, health, and the retained overlay. The default selection may already match the three backend images in the existing installation. To exercise a backend replacement live, use a separately approved compatible release on a disposable installation.
4. Port-forward Web at the port matching PUBLIC_WEB_ORIGIN. In the Step 4C.1 example, this is local port 4300. Use the synthetic Student Reservation, Lab Assistant Handover, and Return workflow against the disposable database to verify login, redirects, service calls and the intended restricted-role/RLS behavior.

   ~~~powershell
   kubectl --context=minikube -n unitrack port-forward service/web 4300:3000
   ~~~

5. Test deliberate rollout failure only on a disposable integration cluster, with the known-good images available. The PowerShell suite covers the failure and recovery paths without disrupting an existing cluster. Clear the two build environment variables at the end of your local session.

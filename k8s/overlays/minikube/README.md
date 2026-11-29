# UniTrack Minikube runtime configuration

This overlay configures the `unitrack` namespace for local backend integration.
It inherits the smoke images from `../../base`. Verify the disposable database,
its restricted runtime logins, and the required Secrets before applying. The
synthetic Web image supports process checks and can be used as an in-cluster
test client. Browser sign-in depends on a separate approved Auth configuration
and a Web image built for it.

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

## Build Web for the approved test project

After verifying the URL and publishable key belong to the same approved
non-production Supabase project, supply those two public values in the
PowerShell environment. The following commands forward only the named public
variables to the existing Dockerfile. Next.js embeds them at build time. For a
new test build, use a fresh tag that matches the overlay image override.

```powershell
if ([string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_SUPABASE_URL) -or
    [string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)) {
  throw 'The approved public Supabase build settings are required.'
}

docker build --target web `
  --build-arg NEXT_PUBLIC_SUPABASE_URL `
  --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY `
  --tag unitrack-web:minikube-test .
if ($LASTEXITCODE -ne 0) { throw 'Web image build failed.' }

minikube -p minikube image load unitrack-web:minikube-test --daemon --pull=false
if ($LASTEXITCODE -ne 0) { throw 'Minikube image import failed.' }
```

After the image is available and the approved runtime configuration is complete,
add this image override to the Minikube overlay and validate the rendered result.

```yaml
images:
  - name: unitrack-web
    newTag: minikube-test
```

From the repository root, the following validation renders the overlay and asks
the local API server to validate it without persisting resources. A successful
dry run validates the manifests. The kubelet resolves Secret and ConfigMap
references later, when it prepares a container.

```powershell
kubectl config current-context
kubectl kustomize k8s/overlays/minikube
kubectl --context=minikube apply --dry-run=server --validate=strict -k k8s/overlays/minikube
```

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

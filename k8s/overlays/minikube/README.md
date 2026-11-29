# UniTrack Minikube runtime configuration

This overlay configures the `unitrack` namespace for local integration. It
inherits the Users and Equipment smoke images from `../../base`, selects
`unitrack-web:local-auth-step3e-reservations` for browser sign-in, and uses
`unitrack-loans:step3e-reservations` for the Student reservation read. Verify
the disposable database, its restricted runtime logins, and the required
Secrets before applying. The local Auth service and disposable UniTrack
PostgreSQL database are separate dependencies.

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

## Build Web for isolated local Auth

Start with a healthy, unlinked local Supabase Auth project outside this
repository. Verify the local gateway is reachable from Minikube and that the
publishable key belongs to that same local project. Supply the publishable key
through `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the build process environment.
If using the Supabase CLI to retrieve it, capture the status output privately
and extract only the publishable key. CLI status can also contain credentials.

The commands below use the local gateway route verified with the Docker Desktop
Minikube profile. Next.js embeds the named public settings at build time.
`local-auth-step3e-reservations` is a local-only tag. On another computer, rebuild it using
that computer's isolated Auth project's publishable key and load it into its
Minikube image store before applying the overlay. The base uses
`imagePullPolicy: Never`, so Kubernetes expects the image to be present locally.

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL = 'http://host.minikube.internal:54321'
if ([string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)) {
  throw 'The local Supabase publishable key is required.'
}

docker build --target web `
  --build-arg NEXT_PUBLIC_SUPABASE_URL `
  --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY `
  --tag unitrack-web:local-auth-step3e-reservations .
if ($LASTEXITCODE -ne 0) { throw 'Web image build failed.' }

minikube -p minikube image load unitrack-web:local-auth-step3e-reservations --daemon --pull=false
if ($LASTEXITCODE -ne 0) { throw 'Minikube image import failed.' }
```

`step3e-reservations` is also a local-only tag. Build Web and Loans from the
same revision so they use compatible shared reservation contracts. Build and
load Loans, then roll it out before Web so the Student dashboard can read its
reservations when the new Web Pod starts serving traffic.

```powershell
docker build --target loans --tag unitrack-loans:step3e-reservations .
if ($LASTEXITCODE -ne 0) { throw 'Loans image build failed.' }

minikube -p minikube image load unitrack-loans:step3e-reservations --daemon --pull=false
if ($LASTEXITCODE -ne 0) { throw 'Minikube Loans image import failed.' }
```

Use a fresh local tag and update the overlay to match when replacing an existing
test image. Keep the previous image available for rollback.

From the repository root, the following validation renders the overlay and asks
the local API server to validate it without persisting resources. A successful
dry run validates the manifests. The kubelet resolves Secret and ConfigMap
references later, when it prepares a container.

```powershell
kubectl config current-context
kubectl kustomize k8s/overlays/minikube
kubectl --context=minikube apply --dry-run=server --validate=strict -k k8s/overlays/minikube
```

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

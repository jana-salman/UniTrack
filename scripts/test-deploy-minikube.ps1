$ErrorActionPreference = 'Stop'
$module = Import-Module (Join-Path $PSScriptRoot 'MinikubeDeployment.psm1') -Force -PassThru
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-deploy-tests-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $testRoot | Out-Null
$oldUrl = $env:NEXT_PUBLIC_SUPABASE_URL
$oldKey = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
$oldCiToken = $env:UNITRACK_GITHUB_TOKEN
$passed = 0
$failed = 0

& $module {
    $script:realTool = (Get-Item Function:Invoke-Tool).ScriptBlock
    $script:realCiMetadata = (Get-Item Function:Get-CiMetadata).ScriptBlock

    function script:New-Labels($Name, $Revision) {
        @{
            'org.opencontainers.image.source' = 'https://github.com/jana-salman/UniTrack'
            'org.opencontainers.image.revision' = $Revision
            'org.opencontainers.image.title' = "UniTrack $Name"
        }
    }

    function script:Runtime($Image) {
        $hash = [Security.Cryptography.SHA256]::Create()
        try { $id = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Image))).Replace('-', '').ToLowerInvariant() }
        finally { $hash.Dispose() }
        @{ id = "sha256:$id"; repoDigests = @($Image | Where-Object { $_ -match '@sha256:' }) }
    }

    function script:Image-Archive($Reference) {
        $config = @{ digest = (Runtime $Reference).id }
        $manifestType = 'application/vnd.oci.image.manifest.v1+json'
        if ($Reference -match '@sha256:') {
            $digest = ($Reference -split '@')[1]
            return @{
                descriptor = @{ digest = $digest; mediaType = 'application/vnd.docker.distribution.manifest.v2+json' }
                blobs = @{ $digest = @{ config = $config } }
            }
        }

        $digest = (Runtime "$Reference index").id
        $manifest = (Runtime "$Reference manifest").id
        $attestation = (Runtime "$Reference attestation").id
        $platforms = @(
            @{ digest = $manifest; mediaType = $manifestType; platform = @{ os = 'linux'; architecture = 'amd64' } }
            @{ digest = $attestation; mediaType = $manifestType; platform = @{ os = 'unknown'; architecture = 'unknown' } }
        )
        @{
            descriptor = @{ digest = $digest; mediaType = 'application/vnd.oci.image.index.v1+json' }
            blobs = @{ $digest = @{ manifests = $platforms }; $manifest = @{ config = $config } }
        }
    }

    function script:Json($Object) { ConvertTo-Json -InputObject $Object -Depth 25 -Compress }

    function script:Get-CiMetadata($Path) {
        if ($Path.EndsWith('/jobs')) {
            $jobs = @('Test, lint, type-check, and build') + ('users','equipment','loans','web' | ForEach-Object {
                if ($script:approved.LegacyPublic -or $script:state.legacyCiJobs) { "Publish $_ image" }
                else { "Publish $_ audited public image" }
            })
            return @{ jobs = $jobs | ForEach-Object { @{
                name = $_; conclusion = 'success'
                steps = @(@{ name = 'Audit exact image config and every layer before public release'
                    conclusion = $(if ($script:state.failedAudit) { 'failure' } else { 'success' })
                })
            } } }
        }
        $event = if ($script:approved.LegacyPublic -or $script:state.legacyCiEvent) { 'push' } else { 'workflow_dispatch' }
        @{
            id = $script:approved.runId; head_sha = $(if ($script:state.wrongCiRevision) { 'a' * 40 } else { $script:approved.revision }); event = $event; head_branch = 'main'
            repository = @{ full_name = $script:repository }; head_repository = @{ full_name = $script:repository }
            path = '.github/workflows/unitrack-ci.yml'; conclusion = 'success'; run_attempt = 1
        }
    }

    function script:Read-Host($Prompt) {
        $script:state.prompted = $true
        $script:state.answer
    }

    function script:Get-Command {
        param($Name, $CommandType, $ErrorAction = 'Stop')
        if ($script:state.missingTool -cne $Name) {
            Microsoft.PowerShell.Core\Get-Command $Name -CommandType $CommandType -ErrorAction $ErrorAction
        }
    }

    function script:Invoke-Tool {
        param($Tool, [string[]]$Arguments, $Action, [int]$Seconds = 30, [string]$InputText, [switch]$WebBuildProgress)
        $script:state.calls.Add("$Tool $($Arguments -join ' ')")
        if ($Tool -ceq 'curl' -and $script:state.ciHttp) {
            $script:state.ciArguments = $Arguments
            $script:state.ciStdin = $InputText
            return $script:state.ciHttp
        }
        if ($Tool -eq 'git' -and $Action -eq 'Read approved Web Auth template') {
            return 'NEXT_PUBLIC_SUPABASE_URL=https://abcdefghijklmnopqrst.supabase.co'
        }
        if ($Tool -eq 'git' -or ($Tool -eq 'kubectl' -and $Arguments[0] -eq 'kustomize') -or
            ($Tool -eq 'tar' -and $Arguments[0] -eq '-xf')) {
            return (& $script:realTool $Tool $Arguments $Action $Seconds $InputText)
        }
        if ($Tool -eq 'docker') {
            $argsWithoutContext = $Arguments[2..($Arguments.Count - 1)]
            $reference = $Arguments[-1]
            switch ($argsWithoutContext[0]) {
                'context' { return 'npipe:////./pipe/fixture-docker' }
                'info' { return 'io.containerd.snapshotter.v1' }
                'buildx' {
                    if ($script:state.noRegistry) { throw 'GHCR tag metadata unavailable.' }
                    $name = [regex]::Match($reference, 'unitrack-(users|equipment|loans)').Groups[1].Value
                    if ($argsWithoutContext -contains '--raw') {
                        return (Json @{
                            mediaType = 'application/vnd.docker.distribution.manifest.v2+json'
                            config = @{ digest = (Runtime $reference).id }
                        })
                    }
                    if ($argsWithoutContext[-2] -eq '{{.Manifest.Digest}}') {
                        if ($script:state.registryMismatch) { return ('sha256:' + ('0' * 64)) }
                        return ($script:approved.images.$name -split '@')[1]
                    }
                    $revision = $script:approved.revision
                    if ($script:state.mixed -and $name -eq 'loans') { $revision = 'a' * 40 }
                    return (Json @{ os = 'linux'; architecture = 'amd64'; config = @{ Labels = (New-Labels $name $revision) } })
                }
                'pull' { return '' }
                'run' { if ($InputText -notmatch 'process.getuid') { throw 'Offline verifier missing.' }; return '' }
                'build' {
                    $script:state.web = $Arguments[-2]
                    $recipe = [array]::IndexOf($Arguments, '--file')
                    if ($recipe -ge 0) {
                        if (-not $WebBuildProgress -or $Arguments -cnotcontains '--progress=plain') {
                            throw 'The hosted Web build must report safe plain progress.'
                        }
                        $original = Get-Content -LiteralPath (Join-Path $Arguments[-1] 'Dockerfile') -Raw
                        $modified = Get-Content -LiteralPath $Arguments[$recipe + 1] -Raw
                        $expected = $original.Replace('    fi && npm run build --workspace=@unitrack/web', '    fi && npm run build --workspace=@unitrack/web -- --webpack')
                        $lock = Get-Content -LiteralPath (Join-Path $Arguments[-1] 'package-lock.json') -Raw
                        if ($lock -cmatch '"node_modules/@tailwindcss/oxide-linux-x64-gnu"\s*:\s*\{') {
                            $expected = $expected.Replace('RUN npm ci --no-audit --no-fund',
                                'RUN npm ci --no-audit --no-fund --include=optional && node -e "require(''@tailwindcss/oxide-linux-x64-gnu'')"')
                        }
                        if ($modified -cne $expected) {
                            throw 'Unexpected change to the approved hosted Web recipe.'
                        }
                        $script:state.webpackRecipe = $true
                    }
                    return ''
                }
                'image' {
                    if ($argsWithoutContext[1] -eq 'save') { $script:state.saved = $reference; return '' }
                    $name = [regex]::Match($reference, 'unitrack-(users|equipment|loans|web)').Groups[1].Value
                    $revision = $script:approved.revision
                    if ($script:state.localRevisionMismatch -ceq $name) { $revision = 'a' * 40 }
                    $descriptor = (Image-Archive $reference).descriptor
                    $id = $descriptor.digest
                    if ($name -ceq 'web' -and $script:state.noWebDescriptor) {
                        $descriptor = $null
                        $id = (Runtime $reference).id
                    }
                    return (Json @(@{
                        Os = 'linux'; Architecture = 'amd64'; Config = @{ Labels = (New-Labels $name $revision) }
                        Id = $id; Descriptor = $descriptor; RepoDigests = @($reference)
                    }))
                }
            }
        }
        if ($Tool -eq 'tar' -and $Arguments[0] -eq '-xOf') {
            $archive = Image-Archive $script:state.saved
            if ($Arguments[-1] -ceq 'index.json') {
                if ($script:state.wrongArchiveDigest) { $archive.descriptor.digest = 'sha256:' + ('0' * 64) }
                return (Json @{ manifests = @($archive.descriptor) })
            }
            $digest = 'sha256:' + ($Arguments[-1] -replace '^blobs/sha256/', '')
            $blob = $archive.blobs[$digest]
            if (-not $blob) { throw 'Unexpected archive blob requested.' }
            if ($script:state.ambiguousPlatform -and $blob.manifests) {
                $blob.manifests[1].platform = @{ os = 'linux'; architecture = 'amd64' }
            }
            return (Json $blob)
        }
        if ($Tool -eq 'minikube') {
            if ($Arguments[-1] -eq 'cat /etc/machine-id') {
                if ($script:state.wrongProfile) { return 'b' * 32 }
                return 'a' * 32
            }
            if ($Arguments[-1] -match '^sudo crictl inspecti (.+)$') {
                $ref = $Matches[1] -replace '^docker.io/library/', ''
                if ($script:state.missingRollback -and $ref -eq 'unitrack-users:previous') {
                    throw 'Previous image unavailable.'
                }
                $runtime = Runtime $ref
                if ($script:state.configMismatch -and $ref -match "unitrack-$($script:state.configMismatch)[:@]" -and $ref -notmatch ':previous$') {
                    $runtime.id = 'sha256:' + ('f' * 64)
                }
                return (Json @{ status = $runtime })
            }
            return ''
        }
        if ($Tool -eq 'node' -and $Action -eq 'Verify hosted Auth public key and TLS') {
            if ($InputText -cne 'sb_publishable_fixture_canary') { throw 'Missing hosted Auth probe input.' }
            return ''
        }
        if ($Tool -ne 'kubectl') { throw "Unexpected fixture command: $Tool." }
        if ($Arguments[0] -eq 'config') { return $script:state.context }
        if ($Arguments[0] -cne '--context=minikube' -or $Arguments[1] -cne "--namespace=$($script:state.expectedNamespace)") {
            throw 'Fixture observed unscoped Kubernetes command.'
        }
        $command = $Arguments[3]
        $resource = $Arguments[4]
        $name = ($Arguments -join ' ') -replace '^.*(?:deployment/|name=|pod/)(users|equipment|loans|web).*$', '$1'
        switch ($command) {
            'get' {
                switch -Wildcard ($resource) {
                    'namespace' { return (Json @{ metadata = @{ name = $script:state.namespace }; status = @{ phase = 'Active' } }) }
                    'nodes' {
                        return (Json @{ items = @(@{ status = @{
                            conditions = @(@{ type = 'Ready'; status = 'True' })
                            nodeInfo = @{ operatingSystem = 'linux'; architecture = 'amd64'; containerRuntimeVersion = 'containerd://fixture'; machineID = ('a' * 32) }
                        } }) })
                    }
                    'deployments' { return $script:state.bootstrapDeployments }
                    'secret/unitrack-internal-auth' {
                        return (Json @{ data = @{ INTERNAL_JWT_SECRET = [Convert]::ToBase64String([byte[]]::new(32)) } })
                    }
                    'secret/unitrack-*-db' {
                        $service = $resource.Split('-')[-2]
                        if ($script:state.missingSecret -eq $service) { throw 'Secret unavailable.' }
                        $port = if ($service -eq 'loans') { 5432 } else { 6543 }
                        if ($script:state.mixedDatabase -eq $service) { $port = 6543 }
                        $connection = "postgresql://unitrack_${service}_runtime.abcdefghijklmnopqrst:synthetic_canary@aws-0-test.pooler.supabase.com:${port}/postgres?sslmode=verify-full"
                        return (Json @{ data = @{ DATABASE_URL = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($connection)) } })
                    }
                    'configmap/unitrack-hosted-db-ca' {
                        return (Json @{ data = @{ 'root.crt' = "-----BEGIN CERTIFICATE-----`nfixture" } })
                    }
                    'deployment/*' { return (Json $script:state.deployments[$name]) }
                    'replicasets' {
                        $d = $script:state.deployments[$name]
                        return (Json @{ items = @(@{ metadata = @{
                            uid = "$name-rs"; annotations = $d.metadata.annotations
                            ownerReferences = @(@{ controller = $true; uid = $d.metadata.uid })
                        } }) })
                    }
                    'pods' {
                        $d = $script:state.deployments[$name]
                        $image = $d.spec.template.spec.containers[0].image
                        $restarts = [int](($script:state.restart -eq $name -and $image -notmatch ':previous$') -or
                            ($script:state.historicalRestart -eq $name -and $image -match ':previous$'))
                        $ready = -not ($script:state.unready -eq $name -and $image -notmatch ':previous$')
                        return (Json @{ items = @(@{
                            metadata = @{ name = "$name-$($d.metadata.generation)-pod"; uid = "$name-$($d.metadata.generation)-pod"; ownerReferences = @(@{ controller = $true; uid = "$name-rs" }) }
                            spec = @{ containers = @(@{ image = $image }) }
                            status = @{ conditions = @(@{ type = 'Ready'; status = $(if ($ready) { 'True' } else { 'False' }) })
                                containerStatuses = @(@{ name = 'app'; ready = $ready; restartCount = $restarts; imageID = (Runtime $image).id })
                            }
                        }) })
                    }
                    'events' {
                        $warnings = @()
                        $affectedPods = switch ($script:state.warningMode) {
                            'outgoing' { if ($script:state.writes.Count -ge 1) { 'users-1-pod' } }
                            'startup' { if ($script:state.writes.Count -ge 1) { 'users-2-pod' } }
                            'rollback' { if ($script:state.writes.Count -ge 2) { 'users-1-pod'; 'users-3-pod' } }
                        }
                        foreach ($pod in $affectedPods) {
                            $warnings += @{
                                metadata = @{ uid = $pod; resourceVersion = '2' }
                                reason = 'Unhealthy'; count = 1
                                message = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
                                involvedObject = @{ kind = 'Pod'; name = $pod }
                            }
                        }
                        return (Json @{ items = $warnings })
                    }
                }
            }
            'rollout' {
                $d = $script:state.deployments[$name]
                if ($script:state.failRollout -eq $name -and $d.spec.template.spec.containers[0].image -notmatch ':previous$') {
                    throw "Wait for $name rollout failed (exit 1)."
                }
                if ($script:state.timeout -eq $name -and $d.spec.template.spec.containers[0].image -notmatch ':previous$') {
                    if ($Arguments -cnotcontains '--timeout=120s') { throw 'Missing rollout timeout.' }
                    throw "Wait for $name rollout timed out."
                }
                return ''
            }
            'exec' {
                if ($script:state.failRestore -eq $name -and $script:state.writes.Count -gt 2 -and
                    $script:state.deployments[$name].spec.template.spec.containers[0].image -match ':previous$') {
                    throw "Restored $name Pod /health failed."
                }
                if ($Arguments[8] -ceq 'node' -and $Arguments[9] -ceq '-e') {
                    $script:state.probes[$Action] = $Arguments[10]
                }
                if ($script:state.noAuthRoute -and $Action -match 'route to isolated Auth') { throw 'Auth route unavailable.' }
                return ''
            }
            'apply' {
                if ($Arguments -cnotcontains '--dry-run=server') { throw 'Unexpected live apply.' }
                $file = $Arguments[7]
                $name = [IO.Path]::GetFileNameWithoutExtension($file)
                if ($name -eq 'rendered') { return '' }
                $d = (Json $script:state.deployments[$name]) | ConvertFrom-Json
                $imageLine = Get-Content -LiteralPath $file | Where-Object { $_ -match '^ +image: ' }
                $d.spec.template.spec.containers[0].image = $imageLine.Trim().Substring(7)
                if ($script:state.drift -eq $name) { $d.spec.replicas = 2 }
                return (Json $d)
            }
            'patch' {
                $patch = Get-Content -LiteralPath $Arguments[7] -Raw | ConvertFrom-Json
                if ($name -eq 'rendered') { return '' }
                $d = (Json $script:state.deployments[$name]) | ConvertFrom-Json
                if ($patch.Count -ne 4 -or $patch[0].value -cne $d.metadata.uid -or
                    $patch[1].value -cne $d.metadata.resourceVersion -or
                    $patch[2].value -cne $d.spec.template.spec.containers[0].image -or
                    $patch[3].path -cne '/spec/template/spec/containers/0/image') {
                    throw 'Patch compare-and-swap invariant failed.'
                }
                $d.spec.template.spec.containers[0].image = $patch[3].value
                if ($Arguments -cnotcontains '--dry-run=server') {
                    $script:state.writes.Add("$name $($patch[3].value)")
                    $d.metadata.generation++
                    $d.status.observedGeneration = $d.metadata.generation
                    if ($script:state.failedCondition -eq $name) {
                        $d.status.conditions[1].status = $(if ($patch[3].value -match ':previous$') { 'True' } else { 'False' })
                    }
                    if ($script:state.wrongReplicaCount -eq $name) {
                        $d.status.readyReplicas = [int]($patch[3].value -match ':previous$')
                    }
                    $d.metadata.resourceVersion = [string]$d.metadata.generation
                    $d.metadata.annotations.'deployment.kubernetes.io/revision' = [string]$d.metadata.generation
                    $script:state.deployments[$name] = $d
                }
                return (Json $d)
            }
        }
        throw "Unexpected fixture action: $Action."
    }

    function script:Reset-Fixture {
        $script:approved = Read-Release (Join-Path $PSScriptRoot 'releases/step4c1.json')
        $script:state = @{
            context = 'minikube'; namespace = 'unitrack'; expectedNamespace = 'unitrack'; deployments = @{}; answer = 'DEPLOY minikube/unitrack'
            calls = (New-Object 'Collections.Generic.List[string]'); writes = (New-Object 'Collections.Generic.List[string]')
            prompted = $false; probes = @{}
        }
        foreach ($name in $script:services.Keys) {
            $script:state.deployments[$name] = (Json @{
                metadata = @{ uid = "$name-uid"; generation = 1; resourceVersion = '1'; annotations = @{ 'deployment.kubernetes.io/revision' = '1' } }
                status = @{
                    observedGeneration = 1; replicas = 1; updatedReplicas = 1; readyReplicas = 1; availableReplicas = 1
                    conditions = @(@{ type = 'Available'; status = 'True' }, @{ type = 'Progressing'; status = 'True' })
                }
                spec = @{ replicas = 1; template = @{ spec = @{ containers = @(@{ name = 'app'; image = "unitrack-$($name):previous"; imagePullPolicy = 'Never' }) } } }
            }) | ConvertFrom-Json
        }
        $env:NEXT_PUBLIC_SUPABASE_URL = 'http://isolated-auth.test:54321'
        $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fixture_canary'
    }
}

function Run-Test($Name, [scriptblock]$Check) {
    try {
        & $module { Reset-Fixture }
        & $Check
        $script:passed++
        Write-Host "PASS $Name"
    } catch {
        $script:failed++
        Write-Host "FAIL $Name -- $($_.Exception.Message) $($_.ScriptStackTrace)"
    }
}

function Assert-True($Condition, $Message) {
    if (-not $Condition) { throw $Message }
}

function Expect-Error([scriptblock]$Call, $Pattern) {
    try { & $Call } catch {
        Assert-True ($_.Exception.Message -match $Pattern) "Expected $Pattern, received $($_.Exception.Message)"
        return
    }
    throw "Expected an error matching $Pattern."
}

function Get-State { & $module { $script:state } }
function Configure([scriptblock]$Change) { & $module $Change }
function Get-Report($Root) { Get-ChildItem -LiteralPath $Root -Filter deployment.json -Recurse | Get-Content -Raw | ConvertFrom-Json }

function New-AuditedReleaseFixture {
    $path = Join-Path $testRoot 'audited-release.json'
    $release = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'releases/step4c1.json') -Raw).Replace('46289628030', '46289628031')
    $release | Set-Content -LiteralPath $path
    & $module { param($releasePath) $script:approved = Read-Release $releasePath } $path
    $path
}

function New-HostedParameters {
    Configure {
        $script:state.namespace = 'unitrack-hosted'; $script:state.expectedNamespace = 'unitrack-hosted'
        $env:NEXT_PUBLIC_SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co'
    }
    @{
        Environment = 'Hosted'; HostedProjectRef = 'abcdefghijklmnopqrst'
        HostedPoolerHost = 'aws-0-test.pooler.supabase.com'
        ReleasePath = (New-AuditedReleaseFixture); ConfirmHostedPrerequisites = $true
    }
}

try {
    $env:UNITRACK_GITHUB_TOKEN = $null
    Run-Test 'GitHub metadata uses anonymous HTTPS without a token' {
        $metadata = & $module {
            $script:state.ciHttp = "HTTP/2 200`r`ncontent-type: application/json`r`n`r`n" + (Json @{ id = 123 })
            & $script:realCiMetadata 'runs/123/attempts/1'
        }
        $state = Get-State
        Assert-True ($metadata.id -eq 123 -and -not $state.ciStdin -and $state.ciArguments -cnotcontains '--config') 'Expected anonymous release metadata.'
        Assert-True ($state.ciArguments[0] -ceq '--disable' -and $state.ciArguments -cnotcontains '--location' -and
            $state.ciArguments[-1] -ceq 'https://api.github.com/repos/jana-salman/UniTrack/actions/runs/123/attempts/1') 'Expected a fixed HTTPS endpoint with curl defaults disabled.'
    }
    Run-Test 'GitHub metadata passes the optional token only through stdin' {
        $env:UNITRACK_GITHUB_TOKEN = 'fixture_metadata_canary'
        try {
            $metadata = & $module {
                $script:state.ciHttp = "HTTP/1.1 200 OK`r`ncontent-type: application/json`r`n`r`n" + (Json @{ jobs = @() })
                & $script:realCiMetadata 'runs/123/attempts/1/jobs'
            }
            $state = Get-State
            Assert-True ($null -ne $metadata.jobs -and $state.ciArguments -ccontains '--config' -and
                $state.ciArguments[-2] -ceq '-' -and ($state.ciArguments -join ' ') -cnotmatch 'fixture_metadata_canary' -and
                $state.ciStdin -ceq ('header = "Authorization: Bearer fixture_metadata_canary"' + [char]10)) 'Expected stdin-only authentication.'
            $presentInChild = & $module {
                & $script:realTool node @('-e', 'process.stdout.write(String(Object.hasOwn(process.env, "UNITRACK_GITHUB_TOKEN")))') 'Check child environment' 10
            }
            Assert-True ($presentInChild -ceq 'false') 'Expected the process wrapper to remove the token from the child environment.'
        } finally { $env:UNITRACK_GITHUB_TOKEN = $null }
    }
    Run-Test 'startup can verify metadata after clearing the token from its environment' {
        $metadata = & $module {
            $script:startupGitHubToken = 'fixture_startup_canary'
            try {
                $script:state.ciHttp = "HTTP/2 200`r`n`r`n" + (Json @{ id = 123 })
                & $script:realCiMetadata 'runs/123/attempts/1'
            } finally { Remove-Variable startupGitHubToken -Scope Script }
        }
        Assert-True ($metadata.id -eq 123 -and (Get-State).ciStdin -cmatch 'Authorization: Bearer fixture_startup_canary') 'Expected authentication from startup process memory.'
    }
    Run-Test 'GitHub primary rate limits report the UTC reset and an authentication option' {
        Expect-Error {
            & $module {
                $epoch = [DateTimeOffset]::Parse('2026-12-02T15:03:04Z').ToUnixTimeSeconds()
                $script:state.ciHttp = "HTTP/2 403`r`nX-RateLimit-Remaining: 0`r`nX-RateLimit-Reset: $epoch`r`n`r`n{}"
                & $script:realCiMetadata 'runs/123/attempts/1'
            }
        } 'rate limit reached \(HTTP 403\).*Retry after 2026-12-02 15:03:04 UTC.*UNITRACK_GITHUB_TOKEN'
    }
    Run-Test 'GitHub secondary rate limits report Retry-After' {
        Expect-Error {
            & $module {
                $script:state.ciHttp = "HTTP/2 429`r`nRetry-After: 90`r`n`r`n{}"
                & $script:realCiMetadata 'runs/123/attempts/1/jobs'
            }
        } 'rate limit reached \(HTTP 429\).*Retry after \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC'
    }
    Run-Test 'GitHub metadata errors omit the response body' {
        Expect-Error {
            & $module {
                $script:state.ciHttp = "HTTP/2 403`r`nx-ratelimit-remaining: 12`r`n`r`nfixture_private_body"
                & $script:realCiMetadata 'runs/123/attempts/1'
            }
        } '^Read GitHub Actions metadata failed \(HTTP 403\)\. Check repository access and token permissions\.$'
    }
    Run-Test 'malformed GitHub tokens and metadata paths fail before starting curl' {
        $env:UNITRACK_GITHUB_TOKEN = "invalid`nvalue"
        try {
            Expect-Error { & $module { & $script:realCiMetadata 'runs/123/attempts/1' } } '^UNITRACK_GITHUB_TOKEN is not a valid token format\.$'
            Expect-Error { & $module { & $script:realCiMetadata '../elsewhere' } } '^Unexpected GitHub Actions metadata path\.$'
            Assert-True ((Get-State).calls.Count -eq 0) 'Expected metadata validation to fail before invoking curl.'
        } finally { $env:UNITRACK_GITHUB_TOKEN = $null }
    }
    Run-Test 'hosted Web progress reports only known stages and includes the last stage in failures' {
        $output = & $module {
            $fixture = "console.error('#5 [dependencies 9/9] RUN npm ci private-fixture'); console.error('#10 8.4   Running TypeScript ...'); console.error('private-fixture'); process.exitCode = 7"
            try { & $script:realTool node @('-e', $fixture) 'Build local Web image' 10 -WebBuildProgress }
            catch { $_.Exception.Message }
        } 6>&1
        $message = $output -join "`n"
        Assert-True ($message -cmatch 'Hosted Web build: RUN npm ci' -and
            $message -cmatch 'Hosted Web build: Running TypeScript' -and
            $message -cmatch 'failed \(exit 7\). Last stage: Running TypeScript\.' -and
            $message -cnotmatch 'private-fixture') 'Expected safe Web progress and exit diagnostics.'
    }
    Run-Test 'hosted Web recipe checks the locked native Tailwind binding during dependency installation' {
        $source = Join-Path $testRoot 'native-tailwind-recipe'
        New-Item -ItemType Directory -Path $source | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../Dockerfile') -Destination $source
        '{"packages":{"node_modules/@tailwindcss/oxide-linux-x64-gnu":{}}}' | Set-Content (Join-Path $source 'package-lock.json')
        $recipe = Join-Path $source 'Hosted-Web.Dockerfile'
        & $module { param($src, $dst) New-HostedWebRecipe $src $dst } $source $recipe
        $command = 'RUN npm ci --no-audit --no-fund --include=optional && node -e "require(''@tailwindcss/oxide-linux-x64-gnu'')"'
        Assert-True ((Get-Content -LiteralPath $recipe) -ccontains $command) 'Expected the verified native binding to be required before compilation.'
    }
    Run-Test 'hosted bootstrap dry run scopes Kubernetes and performs no image or API writes' {
        $params = New-HostedParameters
        $output = Invoke-UniTrackDeployment @params -HostedBootstrap 6>&1 | Out-String
        $state = Get-State
        Assert-True ($output -match 'Dry run passed' -and $output -match 'hosted-auth-' -and
            $state.writes.Count -eq 0 -and -not $state.prompted -and -not ($state.calls -match '^docker .* (pull|build) ')) 'Unsafe bootstrap dry run.'
        Assert-True (-not ($state.calls -match '--namespace=unitrack ')) 'Hosted run targeted Local.'
    }
    Run-Test 'hosted bootstrap rejects a Local approval phrase and existing Deployments' {
        $params = New-HostedParameters
        Expect-Error { Invoke-UniTrackDeployment @params -HostedBootstrap -Apply } 'authorization was not given'
        Assert-True (-not ((Get-State).calls -match '^docker .* (pull|build) ')) 'Unauthorized image preparation.'
        Configure { $script:state.bootstrapDeployments = 'deployment.apps/web' }
        Expect-Error { Invoke-UniTrackDeployment @params -HostedBootstrap } 'without Deployments'
    }
    Run-Test 'approved hosted bootstrap prepares matching Web and dependencies without patching Deployments' {
        $params = New-HostedParameters
        Configure { $script:state.answer = 'PREPARE minikube/unitrack-hosted' }
        $root = Join-Path $testRoot 'hosted-bootstrap'
        Invoke-UniTrackDeployment @params -HostedBootstrap -Apply -ReportRoot $root
        $report = Get-Report $root
        $state = Get-State
        Assert-True ($report.status -ceq 'prepared' -and $report.namespace -ceq 'unitrack-hosted' -and
            $state.web -match 'hosted-auth-' -and $state.writes.Count -eq 0) 'Bootstrap did not prepare without writes.'
        $deps = Get-ChildItem $root -Recurse -Filter dependencies.yaml | Get-Content -Raw
        Assert-True ($deps -match 'LOANS_DATABASE_SESSION_AFFINITY: confirmed' -and $deps -notmatch 'kind: Deployment|kind: Secret') 'Unexpected bootstrap dependencies.'
    }
    Run-Test 'hosted update uses the existing image rollback safeguards' {
        $params = New-HostedParameters
        Configure { $script:state.answer = 'DEPLOY minikube/unitrack-hosted'; $script:state.failRollout = 'users' }
        $root = Join-Path $testRoot 'hosted-rollback'
        Expect-Error { Invoke-UniTrackDeployment @params -Apply -ReportRoot $root } 'rolled-back'
        Assert-True ((Get-Report $root).rollback.users.image -ceq 'unitrack-users:previous') 'Hosted rollback was not verified.'
    }
    Run-Test 'hosted update reuses verified backend images and compiles Web in production mode with Webpack' {
        $params = New-HostedParameters
        Configure { $script:state.answer = 'DEPLOY minikube/unitrack-hosted' }
        $root = Join-Path $testRoot 'hosted-cache'
        Invoke-UniTrackDeployment @params -Apply -ReportRoot $root
        $state = Get-State
        Assert-True ((Get-Report $root).status -ceq 'deployed' -and $state.webpackRecipe) 'Hosted Web production recipe was not used.'
        Assert-True (-not ($state.calls -match '^docker .* pull |images import')) 'Loaded backends were imported again.'
        Assert-True (@($state.calls | Where-Object { $_ -match 'imagetools inspect --raw ' }).Count -eq 3) 'Loaded backend configs were not compared with pinned manifests.'
    }
    Run-Test 'hosted update rejects a cached backend with the wrong config before any Deployment patch' {
        $params = New-HostedParameters
        Configure { $script:state.answer = 'DEPLOY minikube/unitrack-hosted'; $script:state.configMismatch = 'equipment' }
        $root = Join-Path $testRoot 'hosted-cache-mismatch'
        Expect-Error { Invoke-UniTrackDeployment @params -Apply -ReportRoot $root } 'failed-before-patch'
        Assert-True ((Get-State).writes.Count -eq 0 -and (Get-Report $root).failure -match 'Loaded equipment image config differs') 'Mismatched cached backend was accepted.'
    }
    Run-Test 'wrong hosted project and local-web/hosted-auth mixtures are rejected before Auth probe' {
        $params = New-HostedParameters
        $env:NEXT_PUBLIC_SUPABASE_URL = 'https://zyxwvutsrqponmlkjihg.supabase.co'
        Expect-Error { Invoke-UniTrackDeployment @params } 'approved hosted project ref'
        $params.HostedProjectRef = 'zyxwvutsrqponmlkjihg'
        Expect-Error { Invoke-UniTrackDeployment @params } 'does not match the approved Web Auth template'
        Assert-True (-not ((Get-State).calls -match '^node | get secret/')) 'A mismatched hosted Auth origin was contacted.'
        Configure { Reset-Fixture }
        $env:NEXT_PUBLIC_SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co'
        Expect-Error { Invoke-UniTrackDeployment } 'requires the isolated local Auth'
    }
    Run-Test 'hosted prereqs and separate namespace are mandatory' {
        $params = New-HostedParameters
        $params.ConfirmHostedPrerequisites = $false
        Expect-Error { Invoke-UniTrackDeployment @params } 'confirmation of hosted prerequisites'
        $params.ConfirmHostedPrerequisites = $true
        Expect-Error { Invoke-UniTrackDeployment @params -Namespace unitrack } 'Only the unitrack-hosted namespace'
    }
    Run-Test 'hosted requires all service Secrets and a public Auth key' {
        $params = New-HostedParameters
        Configure { $script:state.missingSecret = 'equipment' }
        Expect-Error { Invoke-UniTrackDeployment @params -HostedBootstrap } 'Secret is missing or invalid for equipment'
        Configure { $script:state.missingSecret = $null }
        $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_secret_synthetic_canary'
        Expect-Error { Invoke-UniTrackDeployment @params -HostedBootstrap } 'publishable key or legacy anon key'
        Assert-True (-not ((Get-State).calls -match '^node ')) 'Invalid configuration reached the Auth probe.'
    }
    Run-Test 'Loans transaction-pool URL is rejected and credentials stay out of errors' {
        $params = New-HostedParameters
        Configure { $script:state.mixedDatabase = 'loans' }
        try { Invoke-UniTrackDeployment @params -HostedBootstrap; throw 'Unexpected success.' }
        catch {
            Assert-True ($_.Exception.Message -match 'Invalid hosted database route.*loans' -and
                $_.Exception.Message -notmatch 'synthetic_canary|postgresql://') 'Invalid Loans route or unsafe output.'
        }
    }
    Run-Test 'hosted Loans requires the verified runtime login' {
        & $module {
            $runtime = 'postgresql://unitrack_loans_runtime.abcdefghijklmnopqrst:synthetic@aws-0-test.pooler.supabase.com:5432/postgres?sslmode=verify-full'
            Assert-HostedDatabaseUrl loans $runtime abcdefghijklmnopqrst aws-0-test.pooler.supabase.com
            $rejected = $false
            try {
                Assert-HostedDatabaseUrl loans ($runtime.Replace('loans_runtime', 'loans_dev')) abcdefghijklmnopqrst aws-0-test.pooler.supabase.com
            } catch {
                $rejected = $_.Exception.Message -ceq 'Invalid restricted hosted database identity for loans.'
            }
            if (-not $rejected) { throw 'A dev Loans login would invalidate runtime session verification.' }
        }
    }
    Run-Test 'hosted database rejects admin, cross-service, local, incorrect-project and weakened TLS URLs' {
        & $module {
            $base = 'postgresql://unitrack_users_runtime.abcdefghijklmnopqrst:synthetic@aws-0-test.pooler.supabase.com:6543/postgres?sslmode=verify-full'
            Assert-HostedDatabaseUrl users $base abcdefghijklmnopqrst aws-0-test.pooler.supabase.com
            foreach ($variant in @(
                $base.Replace('unitrack_users_runtime', 'postgres'),
                $base.Replace('unitrack_users_runtime', 'unitrack_equipment_runtime'),
                $base.Replace('abcdefghijklmnopqrst', 'zyxwvutsrqponmlkjihg'),
                $base.Replace('aws-0-test.pooler.supabase.com', 'localhost'),
                $base.Replace('verify-full', 'require')
            )) {
                $rejected = $false
                try { Assert-HostedDatabaseUrl users $variant abcdefghijklmnopqrst aws-0-test.pooler.supabase.com }
                catch { $rejected = $_.Exception.Message -match '^Invalid (restricted hosted database identity|hosted database route or TLS mode) for users\.$' }
                if (-not $rejected) { throw 'Unsafe hosted URL was accepted or disclosed.' }
            }
        }
    }
    Run-Test 'default dry run only renders, inspects, and simulates patches' {
        $output = Invoke-UniTrackDeployment 6>&1 | Out-String
        $state = Get-State
        Assert-True ($output -match 'Dry run passed' -and -not $state.prompted -and $state.writes.Count -eq 0) 'Dry run changed state or requested authorization.'
        Assert-True (-not ($state.calls -match '^docker .* (pull|build|run) |^minikube .* (cp|image load) ')) 'Dry run performed an image mutation.'
        Assert-True (@($state.calls -match 'patch .*--dry-run=server').Count -eq 4) 'Expected four safe patch validations.'
    }
    Run-Test 'generated Pod health and Auth probes pass node --check' {
        $node = Get-Command node -CommandType Application | Select-Object -First 1
        Invoke-UniTrackDeployment 6>$null
        $probes = (Get-State).probes
        foreach ($probe in @('users Pod /health', 'equipment Pod /health', 'loans Pod /health',
                'web Pod /health', 'Check Web Pod route to isolated Auth')) {
            Assert-True ($probes.ContainsKey($probe) -and $probes[$probe]) "No generated JavaScript captured for $probe."
            $probes[$probe] | & $node.Source --check -
            Assert-True ($LASTEXITCODE -eq 0) "Node rejected the generated JavaScript for $probe."
        }
    }
    Run-Test 'Apply needs exact authorization' {
        Configure { $script:state.answer = 'yes' }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'authorization was not given'
        $state = Get-State
        Assert-True ($state.prompted -and $state.writes.Count -eq 0 -and -not ($state.calls -match '^docker .* pull ')) 'Unauthorized Apply was not read-only.'
    }
    Run-Test 'wrong context is rejected' {
        Configure { $script:state.context = 'other' }
        Expect-Error { Invoke-UniTrackDeployment } 'Select the minikube'
    }
    Run-Test 'wrong namespace argument is rejected' {
        Expect-Error { Invoke-UniTrackDeployment -Namespace other } 'Only the unitrack namespace'
    }
    Run-Test 'unexpected live namespace is rejected' {
        Configure { $script:state.namespace = 'other' }
        Expect-Error { Invoke-UniTrackDeployment } 'active unitrack namespace'
    }
    Run-Test 'wrong Minikube profile node is rejected' {
        Configure { $script:state.wrongProfile = $true }
        Expect-Error { Invoke-UniTrackDeployment } 'does not match the local minikube profile'
    }
    Run-Test 'missing required tool is reported' {
        Configure { $script:state.missingTool = 'docker' }
        Expect-Error { Invoke-UniTrackDeployment } 'Missing required tools: docker'
    }
    Run-Test 'missing release file is rejected' {
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath (Join-Path $testRoot 'missing.json') } 'metadata is missing'
    }
    foreach ($variant in @('invalid digest', 'mutable reference', 'incomplete image set')) {
        Run-Test "$variant is rejected" {
            $release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'releases/step4c1.json') -Raw | ConvertFrom-Json
            switch ($variant) {
                'invalid digest' { $release.images.users = 'ghcr.io/jana-salman/unitrack-users@sha256:123' }
                'mutable reference' { $release.images.users = 'ghcr.io/jana-salman/unitrack-users:latest' }
                'incomplete image set' { $release.images.PSObject.Properties.Remove('users') }
            }
            $file = Join-Path $testRoot 'invalid.json'
            $release | ConvertTo-Json | Set-Content -LiteralPath $file
            Expect-Error { Invoke-UniTrackDeployment -ReleasePath $file } 'exact digest|exactly the three'
        }
    }
    Run-Test 'mixed OCI source revisions fail preflight' {
        Configure { $script:state.mixed = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'revision or target mismatch for loans'
        Assert-True ((Get-State).writes.Count -eq 0) 'Mixed release changed a Deployment.'
    }
    Run-Test 'CI run from another revision is rejected' {
        Configure { $script:state.wrongCiRevision = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'not a successful UniTrack main release'
        Assert-True (-not (Get-State).prompted) 'CI revision mismatch reached Apply.'
    }
    Run-Test 'CI version tag must resolve to the approved digest' {
        Configure { $script:state.registryMismatch = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'version tag and approved digest differ'
    }
    Run-Test 'audited public release validates provenance and renders in dry run without writes' {
        $path = New-AuditedReleaseFixture
        $output = Invoke-UniTrackDeployment -ReleasePath $path 6>&1 | Out-String
        $state = Get-State
        Assert-True ($output -match 'Dry run passed' -and $state.writes.Count -eq 0 -and -not $state.prompted) 'Public release dry run failed or changed state.'
        Assert-True (@($state.calls -match '^docker .*imagetools .*unitrack-').Count -eq 6) 'Expected tag and digest metadata checks.'
    }
    Run-Test 'public release requires a successful image audit in all publication jobs' {
        $path = New-AuditedReleaseFixture
        Configure { $script:state.failedAudit = $true }
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'Required image audit did not succeed'
    }
    Run-Test 'public release requires approved dispatch provenance and audited publication jobs' {
        $path = New-AuditedReleaseFixture
        Configure { $script:state.legacyCiEvent = $true }
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'not a successful UniTrack main release'
        Configure { $script:state.legacyCiEvent = $false; $script:state.legacyCiJobs = $true }
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'Required CI job did not succeed'
    }
    Run-Test 'an alternate package family is rejected' {
        $path = New-AuditedReleaseFixture
        (Get-Content -LiteralPath $path -Raw).Replace('/unitrack-loans@', '/unitrack-ghcr-fixture-loans@') | Set-Content -LiteralPath $path
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'approved GHCR package'
    }
    Run-Test 'exposed first-attempt package family is rejected' {
        $path = New-AuditedReleaseFixture
        (Get-Content -LiteralPath $path -Raw).Replace('/unitrack-', '/unitrack-private-') | Set-Content -LiteralPath $path
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'approved GHCR package'
    }
    Run-Test 'historical public refs are accepted only at their existing pins' {
        $path = Join-Path $testRoot 'changed-public.json'
        $release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'releases/step4c1.json') -Raw | ConvertFrom-Json
        $release.images.loans = 'ghcr.io/jana-salman/unitrack-loans@sha256:' + ('a' * 64)
        $release | ConvertTo-Json | Set-Content -LiteralPath $path
        Expect-Error { Invoke-UniTrackDeployment -ReleasePath $path } 'Only the existing Step 4C.1'
    }
    Run-Test 'unavailable registry metadata fails before any mutation' {
        Configure { $script:state.noRegistry = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'tag metadata unavailable'
        Assert-True ((Get-State).writes.Count -eq 0 -and -not (Get-State).prompted) 'Registry failure reached Apply.'
    }
    Run-Test 'missing Web Auth settings fail preflight' {
        $env:NEXT_PUBLIC_SUPABASE_URL = ''
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'NEXT_PUBLIC_SUPABASE_URL'
        Assert-True (-not (Get-State).prompted) 'Auth validation reached authorization.'
    }
    Run-Test 'a non-publishable Auth key is rejected without printing it' {
        $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_secret_fixture_never_log'
        $message = try { Invoke-UniTrackDeployment -Apply 6>$null; '' } catch { $_.Exception.Message }
        Assert-True ($message -match 'publishable key or legacy anon key' -and $message -notmatch 'fixture_never_log') 'Auth key validation leaked input or accepted a secret.'
    }
    Run-Test 'missing rollback image fails before authorization' {
        Configure { $script:state.missingRollback = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'Previous image unavailable'
        Assert-True (-not (Get-State).prompted) 'Rollback verification happened after authorization.'
    }
    Run-Test 'overlay drift fails before authorization' {
        Configure { $script:state.drift = 'equipment' }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'overlay differs from the live spec'
    }
    Run-Test 'Web Pod Auth reachability is required' {
        Configure { $script:state.noAuthRoute = $true }
        Expect-Error { Invoke-UniTrackDeployment -Apply } 'Auth route unavailable'
    }
    Run-Test 'Apply verifies archive platform configs and deploys in order' {
        $root = Join-Path $testRoot 'success'
        $output = Invoke-UniTrackDeployment -Apply -ReportRoot $root 6>&1 | Out-String
        $state = Get-State
        $report = Get-Report $root
        Assert-True ((($state.writes -replace ' .*') -join ',') -ceq 'users,equipment,loans,web') 'Wrong deployment order.'
        Assert-True ($report.status -eq 'deployed' -and $report.rollout.web.image -eq $state.web) 'Successful rollout was not recorded.'
        Assert-True (-not (($output + (ConvertTo-Json $report -Depth 12) + ($state.calls -join ' ')) -match 'sb_publishable_fixture_canary')) 'Credential canary was exposed.'
    }
    foreach ($target in @('users', 'web')) {
        Run-Test "$target config digest mismatch stops before any Deployment patch" {
            $state = Get-State
            $state.configMismatch = $target
            $root = Join-Path $testRoot "$target-config-mismatch"
            Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'failed-before-patch'
            $report = Get-Report $root
            Assert-True ($state.writes.Count -eq 0 -and $report.failure -match "Imported $target image config differs") 'Wrong config digest was accepted.'
        }

        Run-Test "$target locally inspected image from an incorrect revision fails" {
            $state = Get-State
            $state.localRevisionMismatch = $target
            $root = Join-Path $testRoot "$target-source-mismatch"
            Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'failed-before-patch'
            $report = Get-Report $root
            Assert-True ($state.writes.Count -eq 0 -and $report.failure -match "revision or target mismatch for $target") 'Wrong local source revision was accepted.'
        }
    }
    Run-Test 'backend archive must contain the approved manifest digest' {
        $state = Get-State
        $state.wrongArchiveDigest = $true
        $root = Join-Path $testRoot 'wrong-archive-digest'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'failed-before-patch'
        $report = Get-Report $root
        Assert-True ($state.writes.Count -eq 0 -and $report.failure -match 'unique users image at the expected digest') 'Wrong archive manifest digest was accepted.'
        Assert-True (-not ($state.calls -match '^minikube .*images import')) 'Unapproved archive was imported.'
    }
    Run-Test 'Web archive with ambiguous linux/amd64 manifests is rejected' {
        $state = Get-State
        $state.ambiguousPlatform = $true
        $root = Join-Path $testRoot 'ambiguous-web-platform'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'failed-before-patch'
        $report = Get-Report $root
        Assert-True ($state.writes.Count -eq 0 -and $report.failure -match 'Expected one linux/amd64 manifest') 'Ambiguous Web archive was accepted.'
        Assert-True (-not ($state.calls -match '^minikube .*image load')) 'Ambiguous Web archive was loaded.'
    }
    Run-Test 'Web config identity is verified when Docker reports no descriptor' {
        $state = Get-State
        $state.noWebDescriptor = $true
        $root = Join-Path $testRoot 'web-config-id'
        Invoke-UniTrackDeployment -Apply -ReportRoot $root 6>$null
        Assert-True ((Get-Report $root).status -ceq 'deployed') 'Legacy Web config identity was not accepted.'
    }
    Run-Test 'rollout failure stops forward deployment and restores reverse order' {
        Configure { $script:state.failRollout = 'equipment' }
        $root = Join-Path $testRoot 'rollback'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
        $state = Get-State
        $report = Get-Report $root
        Assert-True ((($state.writes -replace ' .*') -join ',') -ceq 'users,equipment,equipment,users') 'Wrong rollback order or subsequent service was deployed.'
        Assert-True ($report.rollback.users.image -ceq 'unitrack-users:previous' -and
            $report.rollback.equipment.image -ceq 'unitrack-equipment:previous') 'Rollback did not verify the correct images.'
    }
    Run-Test 'rollback verification failure is recorded and remaining restores continue' {
        Configure { $script:state.failRollout = 'equipment'; $script:state.failRestore = 'equipment' }
        $root = Join-Path $testRoot 'failed-rollback'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rollback-incomplete'
        $report = Get-Report $root
        Assert-True ($report.rollback.equipment.error -match 'Pod /health failed' -and $report.rollback.users.image) 'Incomplete recovery was not recorded.'
    }
    Run-Test 'warning from an outgoing Pod is retained without failing the rollout' {
        Configure { $script:state.warningMode = 'outgoing' }
        $root = Join-Path $testRoot 'outgoing-warning'
        Invoke-UniTrackDeployment -Apply -ReportRoot $root
        $report = Get-Report $root
        Assert-True ($report.status -eq 'deployed' -and $report.warnings.rollout.users.events[0].name -ceq 'users-1-pod') 'Outgoing warning caused failure or was lost.'
    }
    Run-Test 'temporary startup warning followed by healthy readiness is diagnostic' {
        Configure { $script:state.warningMode = 'startup' }
        $root = Join-Path $testRoot 'startup-warning'
        Invoke-UniTrackDeployment -Apply -ReportRoot $root
        $report = Get-Report $root
        Assert-True ($report.status -eq 'deployed' -and $report.warnings.rollout.users.events[0].name -ceq 'users-2-pod' -and
            $report.warnings.rollout.users.events[0].reason -ceq 'Unhealthy' -and
            (ConvertTo-Json $report -Depth 12) -notmatch 'fixture_canary') 'Startup warning caused failure, was lost, or leaked the message.'
    }
    Run-Test 'persistent Pod readiness failure rolls back even if rollout status succeeds' {
        Configure { $script:state.unready = 'users'; $script:state.warningMode = 'startup' }
        $root = Join-Path $testRoot 'unready'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
        $report = Get-Report $root
        Assert-True ($report.failure -match 'Pod readiness' -and $report.warnings.rollout.users.events[0].reason -eq 'Unhealthy' -and
            -not $report.rollout.equipment) 'Readiness failure did not stop rollout or retain diagnostics.'
    }
    Run-Test 'rollout timeout stops subsequent deployments' {
        Configure { $script:state.timeout = 'users' }
        $root = Join-Path $testRoot 'timeout'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
        $report = Get-Report $root
        Assert-True ($report.failure -match 'rollout timed out' -and -not $report.rollout.equipment) 'Timeout did not stop rollout.'
    }
    Run-Test 'rollback with historical and startup warnings verifies prior readiness and health' {
        Configure { $script:state.failRollout = 'users'; $script:state.warningMode = 'rollback' }
        $root = Join-Path $testRoot 'rollback-warnings'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
        $report = Get-Report $root
        Assert-True ($report.rollback.users.image -ceq 'unitrack-users:previous' -and $report.rollback.users.replicas -eq 1 -and
            ($report.warnings.rollback.users.events.name -join ',') -ceq 'users-1-pod,users-3-pod') 'Verified rollback or its warnings were not recorded.'
    }
    foreach ($scenario in @('failedCondition', 'wrongReplicaCount')) {
        Run-Test "Deployment verification rejects $scenario" {
            & $module { param($key) $script:state[$key] = 'users' } $scenario
            $root = Join-Path $testRoot $scenario
            Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
            Assert-True ((Get-Report $root).failure -match 'conditions or replica counts') 'Invalid Deployment status was accepted.'
        }
    }
    Run-Test 'stable historical restarts do not block the dry run' {
        Configure { $script:state.historicalRestart = 'users' }
        $output = Invoke-UniTrackDeployment 6>&1 | Out-String
        Assert-True ($output -match 'Dry run passed') 'Historical restarts blocked a healthy preflight.'
    }
    Run-Test 'unexpected container restarts fail rollout' {
        Configure { $script:state.restart = 'users' }
        $root = Join-Path $testRoot 'restart'
        Expect-Error { Invoke-UniTrackDeployment -Apply -ReportRoot $root } 'rolled-back'
        Assert-True ((Get-Report $root).failure -match 'restart verification failed') 'Restart failure was not recorded.'
    }
} finally {
    $env:NEXT_PUBLIC_SUPABASE_URL = $oldUrl
    $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $oldKey
    $env:UNITRACK_GITHUB_TOKEN = $oldCiToken
    Remove-Module $module
    $resolved = (Resolve-Path -LiteralPath $testRoot).ProviderPath
    if ($resolved -eq [IO.Path]::GetFullPath($testRoot) -and
        [IO.Path]::GetDirectoryName($resolved) -eq [IO.Path]::GetTempPath().TrimEnd([IO.Path]::DirectorySeparatorChar)) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
Write-Host "Deployment tests: $passed passed, $failed failed, 0 skipped."
if ($failed) { exit 1 }

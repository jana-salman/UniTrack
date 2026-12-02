$script:services = [ordered]@{ users = 3001; equipment = 3002; loans = 3003; web = 3000 }
$script:repository = 'jana-salman/UniTrack'
$script:root = Split-Path -Parent $PSScriptRoot
$script:utf8 = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'HostedSupabaseDeployment.ps1')

function Write-Text($Path, $Content) {
    [IO.File]::WriteAllText($Path, $Content, $script:utf8)
}

function Invoke-Tool {
    param($Tool, [string[]]$Arguments, $Action, [int]$Seconds = 30, [string]$InputText, [switch]$WebBuildProgress)
    # Quote argv for ProcessStartInfo on Windows PowerShell 5.1.
    $quoted = foreach ($argument in $Arguments) {
        '"' + (($argument -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
    }
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command $Tool -CommandType Application | Select-Object -First 1).Source
    $start.Arguments = $quoted -join ' '
    $start.WorkingDirectory = $script:root
    $start.UseShellExecute = $false
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.RedirectStandardInput = $true
    $start.StandardOutputEncoding = $script:utf8
    $start.EnvironmentVariables.Remove('UNITRACK_GITHUB_TOKEN')
    $process = [Diagnostics.Process]::Start($start)
    try {
        $stdout = $process.StandardOutput.ReadToEndAsync()
        if (-not $WebBuildProgress) { $stderr = $process.StandardError.ReadToEndAsync() }
        if ($InputText) {
            $write = $process.StandardInput.WriteAsync($InputText)
            if (-not $write.Wait($Seconds * 1000)) { throw "$Action timed out." }
        }
        $process.StandardInput.Close()
        $remaining = $Seconds * 1000
        $stage = ''
        if ($WebBuildProgress) {
            $clock = [Diagnostics.Stopwatch]::StartNew()
            $stage = 'Starting Docker build'
            Write-Host "Hosted Web build: $stage"
            while ($true) {
                $remaining = [Math]::Max(0, $Seconds * 1000 - $clock.ElapsedMilliseconds)
                if ($remaining -eq 0) { throw "$Action timed out after $Seconds seconds. Last stage: $stage." }
                $line = $process.StandardError.ReadLineAsync()
                if (-not $line.Wait($remaining)) { throw "$Action timed out after $Seconds seconds. Last stage: $stage." }
                if ($null -eq $line.Result) { break }
                # Print only fixed stage names. Native diagnostics can include configuration.
                if ($line.Result -cmatch '^#\d+ (?:\[[^\]]+\] |[\d.]+\s+[^\w]*|)(load build context|RUN npm ci|RUN npm run build:packages|Creating an optimized production build|Running TypeScript|Collecting page data|Generating static pages|Finalizing page optimization|Collecting build traces|exporting to image)' -and
                    $Matches[1] -cne $stage) {
                    $stage = $Matches[1]
                    Write-Host "Hosted Web build: $stage"
                }
            }
            $remaining = [Math]::Max(0, $Seconds * 1000 - $clock.ElapsedMilliseconds)
        }
        $detail = if ($stage) { " Last stage: $stage." } else { '' }
        if (-not $process.WaitForExit($remaining)) { throw "$Action timed out.$detail" }
        if ($process.ExitCode -ne 0) { throw "$Action failed (exit $($process.ExitCode)).$detail" }
        if (-not $stdout.Wait(5000) -or (-not $WebBuildProgress -and -not $stderr.Wait(5000))) { throw "$Action output timed out.$detail" }
        $stdout.Result.Trim()
    } finally {
        if (-not $process.HasExited) { $process.Kill() }
        $process.Dispose()
    }
}

function Invoke-Kube([string[]]$Arguments, $Action, [int]$Seconds = 30) {
    Invoke-Tool kubectl (@('--context=minikube', "--namespace=$Namespace", "--request-timeout=$($Seconds)s") + $Arguments) $Action ($Seconds + 5)
}

function Invoke-Node($Command, $Action, [int]$Seconds = 30) {
    Invoke-Tool minikube @('-p', 'minikube', 'ssh', '--', $Command) $Action $Seconds
}

function Invoke-Docker([string[]]$Arguments, $Action, [int]$Seconds = 30, [string]$InputText, [switch]$WebBuildProgress) {
    Invoke-Tool docker (@('--context', $DockerContext) + $Arguments) $Action $Seconds $InputText -WebBuildProgress:$WebBuildProgress
}

function Read-Release($Path) {
    try { $release = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop | ConvertFrom-Json }
    catch { throw 'Release metadata is missing or invalid JSON.' }
    if ($release.revision -isnot [string] -or $release.revision -cnotmatch '^[a-f0-9]{40}$' -or
        [string]$release.runId -cnotmatch '^[1-9][0-9]{0,19}$' -or
        [string]$release.attempt -cnotmatch '^[1-9][0-9]{0,5}$') {
        throw 'Release metadata requires a full revision, CI run ID and run attempt.'
    }
    if (@($release.images.PSObject.Properties.Name).Count -ne 3) {
        throw 'Release metadata must contain exactly the three backend images.'
    }
    foreach ($name in @('users', 'equipment', 'loans')) {
        if ($release.images.$name -isnot [string] -or
            $release.images.$name -cnotmatch "\Aghcr\.io/jana-salman/unitrack-$name@sha256:[a-f0-9]{64}\z") {
            throw "Release image for $name must be an exact digest in the approved GHCR package."
        }
    }
    $historical = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'releases/step4c1.json') -Raw | ConvertFrom-Json
    $legacy = $release.runId -eq $historical.runId
    if ($legacy) {
        if ($release.revision -cne $historical.revision -or $release.runId -ne $historical.runId -or $release.attempt -ne $historical.attempt -or
            @('users', 'equipment', 'loans').Where({ $release.images.$_ -cne $historical.images.$_ }).Count) {
            throw 'Only the existing Step 4C.1 release may use the historical public packages.'
        }
    }
    $release | Add-Member -NotePropertyName LegacyPublic -NotePropertyValue $legacy -Force
    return $release
}

function Get-CiMetadata($Path) {
    if ($Path -cnotmatch '\Aruns/[1-9][0-9]{0,19}/attempts/[1-9][0-9]{0,5}(?:/jobs)?\z') {
        throw 'Unexpected GitHub Actions metadata path.'
    }
    $uri = "https://api.github.com/repos/$script:repository/actions/$Path"
    $args = @('--disable', '--include', '--suppress-connect-headers', '--silent', '--show-error', '--compressed', '--max-time', '25',
        '--header', 'Accept: application/vnd.github+json', '--user-agent', 'UniTrack-Minikube-Deploy')
    $config = $null
    $token = if ($script:startupGitHubToken) { $script:startupGitHubToken } else { $env:UNITRACK_GITHUB_TOKEN }
    if (-not [string]::IsNullOrWhiteSpace($token)) {
        if ($token -cnotmatch '\A[A-Za-z0-9._-]{1,512}\z') { throw 'UNITRACK_GITHUB_TOKEN is not a valid token format.' }
        # curl reads this configuration over stdin so the token stays out of argv and child environments.
        $config = 'header = "Authorization: Bearer ' + $token + '"' + [char]10
        $args += @('--config', '-')
    }
    $body = Invoke-Tool curl ($args + $uri) 'Read GitHub Actions metadata (check connectivity and API access)' 30 $config
    do {
        $head = [regex]::Match($body, '\AHTTP/\S+ (?<status>[0-9]{3})[^\r\n]*\r?\n(?<headers>(?:[^\r\n]+\r?\n)*)\r?\n')
        if (-not $head.Success) { throw 'GitHub Actions returned an invalid HTTP response.' }
        $status = [int]$head.Groups['status'].Value
        $headers = $head.Groups['headers'].Value
        $body = $body.Substring($head.Length)
    } while ($status -ge 100 -and $status -lt 200)

    $exhausted = $headers -match '(?im)^x-ratelimit-remaining:[ \t]*0[ \t]*\r?$'
    $retry = [regex]::Match($headers, '(?im)^retry-after:[ \t]*([0-9]{1,9})[ \t]*\r?$')
    if ($status -eq 429 -or ($status -eq 403 -and ($exhausted -or $retry.Success -or $body -match '\brate limit\b'))) {
        $reset = $null
        $epoch = [regex]::Match($headers, '(?im)^x-ratelimit-reset:[ \t]*([0-9]{1,12})[ \t]*\r?$')
        if ($exhausted -and $epoch.Success -and [long]$epoch.Groups[1].Value -le 253402300799) {
            $reset = [DateTimeOffset]::FromUnixTimeSeconds([long]$epoch.Groups[1].Value)
        }
        if ($retry.Success) {
            $retryAt = [DateTimeOffset]::UtcNow.AddSeconds([int]$retry.Groups[1].Value)
            if (-not $reset -or $retryAt -gt $reset) { $reset = $retryAt }
        }
        $message = "GitHub Actions API rate limit reached (HTTP $status)."
        if ($reset) { $message += " Retry after $($reset.ToString('yyyy-MM-dd HH:mm:ss ''UTC''', [Globalization.CultureInfo]::InvariantCulture))." }
        else { $message += ' GitHub did not provide a reset time. Wait before retrying.' }
        if ($exhausted -and -not $config) { $message += ' For authenticated requests, set UNITRACK_GITHUB_TOKEN in this PowerShell session.' }
        throw $message
    }
    if ($status -ne 200) { throw "Read GitHub Actions metadata failed (HTTP $status). Check repository access and token permissions." }
    try { $body | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'GitHub Actions returned invalid release metadata JSON.' }
}

function Assert-CiRelease($Release) {
    $event = if ($Release.LegacyPublic) { 'push' } else { 'workflow_dispatch' }
    $base = "runs/$($Release.runId)/attempts/$($Release.attempt)"
    $run = Get-CiMetadata $base
    if ($run.head_sha -cne $Release.revision -or $run.event -cne $event -or
        $run.head_branch -cne 'main' -or $run.repository.full_name -ine $script:repository -or
        $run.head_repository.full_name -ine $script:repository -or
        $run.path -cne '.github/workflows/unitrack-ci.yml' -or $run.conclusion -cne 'success' -or
        [string]$run.id -ne [string]$Release.runId -or $run.run_attempt -ne $Release.attempt) {
        throw 'The selected CI attempt is not a successful UniTrack main release for the requested revision.'
    }
    $jobs = (Get-CiMetadata "$base/jobs").jobs
    $requiredJobs = @('Test, lint, type-check, and build') + ('users','equipment','loans','web' | ForEach-Object {
        if ($Release.LegacyPublic) { "Publish $_ image" }
        else { "Publish $_ audited public image" }
    })
    foreach ($jobName in $requiredJobs) {
        $job = @($jobs | Where-Object { $_.name -ceq $jobName -and $_.conclusion -ceq 'success' })
        if ($job.Count -ne 1) {
            throw "Required CI job did not succeed in the selected attempt: $jobName."
        }
        if (-not $Release.LegacyPublic -and $jobName -like 'Publish *' -and
            @($job[0].steps | Where-Object {
                $_.name -ceq 'Audit exact image config and every layer before public release' -and $_.conclusion -ceq 'success'
            }).Count -ne 1) {
            throw "Required image audit did not succeed in the selected attempt: $jobName."
        }
    }
}

function Assert-ImageLabels($Labels, $Revision, $Name) {
    if ($Labels.'org.opencontainers.image.source' -cne "https://github.com/$script:repository" -or
        $Labels.'org.opencontainers.image.revision' -cne $Revision -or
        $Labels.'org.opencontainers.image.title' -cne "UniTrack $Name") {
        throw "OCI source, revision or target mismatch for $Name."
    }
}

function Assert-RegistryRelease($Release) {
    foreach ($name in @('users', 'equipment', 'loans')) {
        $reference = $Release.images.$name
        $package, $digest = $reference -split '@', 2
        $tag = "$($package):sha-$($Release.revision)-run-$($Release.runId)-$($Release.attempt)"
        $published = Invoke-Docker @('buildx', 'imagetools', 'inspect', '--format', '{{.Manifest.Digest}}', $tag) "GHCR tag metadata for $name"
        if ($published -cne $digest) { throw "CI version tag and approved digest differ for $name." }
        $config = Invoke-Docker @('buildx', 'imagetools', 'inspect', '--format', '{{json .Image}}', $reference) "Exact GHCR digest metadata for $name" | ConvertFrom-Json
        if ($config.os -cne 'linux' -or $config.architecture -cne 'amd64') {
            throw "Expected a single linux/amd64 image for $name."
        }
        Assert-ImageLabels $config.config.Labels $Release.revision $name
    }
}

function Assert-Target {
    param([switch]$AllowMissingNamespace)

    if ((Invoke-Tool kubectl @('config', 'current-context') 'Read current Kubernetes context') -cne 'minikube') {
        throw 'Select the minikube Kubernetes context before running this script.'
    }
    $namespaceArguments = @('get', 'namespace', $Namespace, '-o', 'json')
    if ($AllowMissingNamespace) { $namespaceArguments += '--ignore-not-found' }
    $namespaceJson = Invoke-Kube $namespaceArguments 'Read target namespace'
    $ns = if ($namespaceJson) { $namespaceJson | ConvertFrom-Json }
    if (($ns -or -not $AllowMissingNamespace) -and
        ($ns.metadata.name -cne $Namespace -or $ns.status.phase -cne 'Active')) {
        throw "Expected an active $Namespace namespace."
    }
    $nodes = Invoke-Kube @('get', 'nodes', '-o', 'json') 'Read Minikube node' | ConvertFrom-Json
    $node = @($nodes.items)[0]
    if ($nodes.items.Count -ne 1 -or $node.status.nodeInfo.operatingSystem -cne 'linux' -or
        $node.status.nodeInfo.architecture -cne 'amd64' -or $node.status.nodeInfo.containerRuntimeVersion -cnotmatch '^containerd://' -or
        @($node.status.conditions | Where-Object { $_.type -eq 'Ready' -and $_.status -eq 'True' }).Count -ne 1) {
        throw 'Expected one Ready linux/amd64 Minikube node using containerd.'
    }
    $machineId = Invoke-Node 'cat /etc/machine-id' 'Read Minikube profile node identity'
    if ($machineId -cnotmatch '^[a-f0-9]{32}$' -or $machineId -cne $node.status.nodeInfo.machineID) {
        throw 'The Kubernetes node does not match the local minikube profile.'
    }
}

function Assert-AuthConfiguration {
    $url = $null
    if ([string]::IsNullOrWhiteSpace($env:NEXT_PUBLIC_SUPABASE_URL) -or
        -not [Uri]::TryCreate([string]$env:NEXT_PUBLIC_SUPABASE_URL, [UriKind]::Absolute, [ref]$url) -or
        $url.Scheme -notin @('http', 'https') -or $url.UserInfo -or $url.Query -or $url.Fragment -or
        $url.AbsolutePath -ne '/' -or $url.IsLoopback -or $url.Host -match '\.invalid$') {
        throw 'Set NEXT_PUBLIC_SUPABASE_URL to the isolated Auth origin reachable from Minikube.'
    }
    if ($Environment -eq 'Hosted') {
        Assert-HostedAuthOrigin $url.AbsoluteUri $HostedProjectRef $HostedPoolerHost
    } elseif ($url.Host -match '\.(supabase\.co|supabase\.in|supabase\.com)$') {
        throw 'The Local deployment requires the isolated local Auth origin.'
    }
    $key = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    if ($key -cmatch '^sb_publishable_[A-Za-z0-9_-]+$') { return }
    try {
        if ($key -cnotmatch '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$') { throw 'Invalid key' }
        $payload = ($key.Split('.')[1]).Replace('-', '+').Replace('_', '/')
        $payload = $payload.PadRight([int]([Math]::Ceiling($payload.Length / 4) * 4), '=')
        $claims = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
        if ($claims.role -cne 'anon' -or ($Environment -eq 'Hosted' -and $claims.ref -cne $HostedProjectRef)) { throw 'Invalid role' }
    } catch { throw 'Set NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY to a publishable key or legacy anon key.' }
}

function Get-Deployment($Name) {
    Invoke-Kube @('get', "deployment/$Name", '-o', 'json') "Read $Name Deployment" | ConvertFrom-Json
}

function Get-App($Deployment) {
    $containers = @($Deployment.spec.template.spec.containers)
    if ($containers.Count -ne 1 -or $containers[0].name -cne 'app' -or
        $containers[0].imagePullPolicy -cne 'Never' -or [int]$Deployment.spec.replicas -lt 1) {
        throw 'Expected an existing Deployment with a single app container, replicas and imagePullPolicy Never.'
    }
    $containers[0]
}

function Get-RuntimeImage($Reference) {
    # Validate before interpolating an argument into the node shell.
    if ($Reference -cnotmatch '^[a-z0-9][a-z0-9._/:@-]{0,254}$') { throw 'Unexpected runtime image reference.' }
    $image = Invoke-Node "sudo crictl inspecti $Reference" 'Resolve image in the Minikube runtime' | ConvertFrom-Json
    if ($image.status.id -cnotmatch '^sha256:[a-f0-9]{64}$' -or
        ($Reference -match '@sha256:' -and $Reference -cnotin $image.status.repoDigests)) {
        throw 'Minikube runtime did not resolve the expected image identity.'
    }
    $image.status
}

function Get-Warnings($Name) {
    $events = Invoke-Kube @('get', 'events', '--field-selector=type=Warning', '-o', 'json') 'Read warning events' | ConvertFrom-Json
    $events.items | Where-Object {
        ($_.involvedObject.kind -eq 'Deployment' -and $_.involvedObject.name -ceq $Name) -or
        ($_.involvedObject.kind -in @('Pod', 'ReplicaSet') -and $_.involvedObject.name -clike "$Name-*")
    }
}

function Assert-Rollout($Name, $Deployment, $Image, $Runtime, $Diagnostics, $RestartBaseline) {
    try {
        Confirm-Rollout $Name $Deployment $Image $Runtime $RestartBaseline
    } finally {
        # Events can arrive late or belong to outgoing Pods. The verified
        # Deployment, Pod and health state determines the rollout outcome.
        try {
            $Diagnostics.events = @(Get-Warnings $Name | ForEach-Object {
                [pscustomobject]@{
                    reason = [string]$_.reason -replace '[^A-Za-z0-9_-]', ''
                    kind = [string]$_.involvedObject.kind -replace '[^A-Za-z]', ''
                    name = [string]$_.involvedObject.name -replace '[^a-z0-9.-]', ''
                    count = $_.count
                }
            })
        } catch {
            $Diagnostics.collectionError = 'Kubernetes warning events could not be read.'
        }
    }
}

function Confirm-Rollout($Name, $Deployment, $Image, $Runtime, $RestartBaseline) {
    Invoke-Kube @('rollout', 'status', "deployment/$Name", "--timeout=$($RolloutSeconds)s") "Wait for $Name rollout" ($RolloutSeconds + 10) | Out-Null
    $current = Get-Deployment $Name
    if ($current.metadata.uid -cne $Deployment.metadata.uid -or (Get-App $current).image -cne $Image -or
        -not (Test-SameSpec $Deployment $current $Image)) {
        throw "$Name Deployment changed unexpectedly."
    }
    $desired = $Deployment.spec.replicas
    $status = $current.status
    $available = @($status.conditions | Where-Object { $_.type -eq 'Available' -and $_.status -eq 'True' })
    $failed = @($status.conditions | Where-Object {
        ($_.type -eq 'Progressing' -and $_.status -eq 'False') -or
        ($_.type -eq 'ReplicaFailure' -and $_.status -eq 'True')
    })
    if ($status.observedGeneration -ne $current.metadata.generation -or $available.Count -ne 1 -or
        $failed.Count -gt 0 -or $status.replicas -ne $desired -or $status.updatedReplicas -ne $desired -or
        $status.readyReplicas -ne $desired -or $status.availableReplicas -ne $desired) {
        throw "$Name Deployment conditions or replica counts did not confirm readiness."
    }
    $label = "app.kubernetes.io/name=$Name"
    $sets = Invoke-Kube @('get', 'replicasets', '-l', $label, '-o', 'json') "Read $Name ReplicaSets" | ConvertFrom-Json
    $revision = $current.metadata.annotations.'deployment.kubernetes.io/revision'
    $active = @($sets.items | Where-Object {
        $_.metadata.annotations.'deployment.kubernetes.io/revision' -eq $revision -and
        @($_.metadata.ownerReferences | Where-Object { $_.controller -and $_.uid -ceq $current.metadata.uid }).Count -eq 1
    })
    if ($active.Count -ne 1) { throw "Unable to identify the active $Name ReplicaSet." }
    $podList = Invoke-Kube @('get', 'pods', '-l', $label, '-o', 'json') "Read $Name Pods" | ConvertFrom-Json
    $pods = @($podList.items | Where-Object {
        -not $_.metadata.deletionTimestamp -and
        @($_.metadata.ownerReferences | Where-Object { $_.controller -and $_.uid -ceq $active[0].metadata.uid }).Count -eq 1
    })
    if ($pods.Count -ne $Deployment.spec.replicas) { throw "Unexpected number of active $Name Pods." }
    $identities = @($Runtime.id) + @($Runtime.repoDigests)
    $observedRestarts = @{}
    foreach ($pod in $pods) {
        $status = @($pod.status.containerStatuses | Where-Object { $_.name -ceq 'app' })
        $uid = [string]$pod.metadata.uid
        # Existing Pods may already have restarted. Newly created Pods start at zero.
        $restarted = $null -ne $RestartBaseline -and $status[0].restartCount -gt [int]$RestartBaseline[$uid]
        $imageId = [string]$status.imageID -replace '^[a-z-]+://', ''
        if (@($pod.status.conditions | Where-Object { $_.type -eq 'Ready' -and $_.status -eq 'True' }).Count -ne 1 -or
            $status.Count -ne 1 -or -not $status[0].ready -or $restarted -or
            $pod.spec.containers[0].image -cne $Image -or $imageId -cnotin $identities) {
            throw "$Name Pod readiness, image identity or restart verification failed."
        }
        $observedRestarts[$uid] = $status[0].restartCount
        $port = $script:services[$Name]
        $health = "fetch('http://127.0.0.1:$port/health',{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
        Invoke-Kube @('exec', "pod/$($pod.metadata.name)", '-c', 'app', '--', 'node', '-e', $health) "$Name Pod /health" | Out-Null
    }
    [pscustomobject]@{
        uid = $current.metadata.uid; generation = $current.metadata.generation
        revision = $revision; replicas = $pods.Count; image = $Image; runtimeId = $Runtime.id
        podRestarts = $observedRestarts
    }
}

function Test-SameSpec($Expected, $Actual, $Image) {
    $originalImage = (Get-App $Expected).image
    try {
        $Expected.spec.template.spec.containers[0].image = $Image
        return ((ConvertTo-Json -InputObject $Expected.spec -Depth 80 -Compress) -ceq
            (ConvertTo-Json -InputObject $Actual.spec -Depth 80 -Compress))
    } finally {
        $Expected.spec.template.spec.containers[0].image = $originalImage
    }
}

function Set-DeploymentImage($Name, $Deployment, $Image, [switch]$DryRun) {
    $patch = @(
        @{ op = 'test'; path = '/metadata/uid'; value = $Deployment.metadata.uid }
        @{ op = 'test'; path = '/metadata/resourceVersion'; value = $Deployment.metadata.resourceVersion }
        @{ op = 'test'; path = '/spec/template/spec/containers/0/image'; value = (Get-App $Deployment).image }
        @{ op = 'replace'; path = '/spec/template/spec/containers/0/image'; value = $Image }
    )
    $path = Join-Path $scratch 'patch.json'
    Write-Text $path (ConvertTo-Json -InputObject $patch -Depth 8)
    $arguments = @('patch', "deployment/$Name", '--type=json', '--patch-file', $path, '-o', 'json')
    if ($DryRun) { $arguments += '--dry-run=server' }
    $result = Invoke-Kube $arguments "Patch $Name image$(if ($DryRun) { ' (server dry run)' })" | ConvertFrom-Json
    if ((Get-App $result).image -cne $Image -or $result.metadata.uid -cne $Deployment.metadata.uid -or
        -not (Test-SameSpec $Deployment $result $Image)) {
        throw "Unexpected $Name patch response."
    }
}

function New-ReleaseOverlay($Directory, $Images) {
    $files = Invoke-Tool git @('ls-files', 'k8s/base/', 'k8s/overlays/minikube/', 'k8s/overlays/hosted-supabase/') 'List tracked Kubernetes sources'
    foreach ($file in $files -split '\r?\n') {
        if ($file -cnotmatch '^k8s/(?:base|overlays/(?:minikube|hosted-supabase))/[A-Za-z0-9_-]+\.(?:yaml|md)$') {
            throw 'Unexpected tracked Kubernetes source path.'
        }
        $destination = Join-Path $Directory $file
        New-Item -ItemType Directory -Path (Split-Path -Parent $destination) -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $script:root $file) -Destination $destination
    }
    $overlay = Join-Path $Directory 'k8s/overlays/minikube'
    $file = Join-Path $overlay 'kustomization.yaml'
    $original = Get-Content -LiteralPath $file -Raw
    $block = [regex]'(?ms)^images:[^\r\n]*\r?\n.*?(?=^[a-zA-Z])'
    if ($block.Matches($original).Count -ne 1) { throw 'Unable to identify the Minikube overlay image block.' }
    $newline = [string][char]10
    $lines = @('images:', '  - name: unitrack-web', "    newTag: $($Images.web.Split(':')[1])")
    foreach ($name in @('users', 'equipment', 'loans')) {
        $package, $digest = $Images[$name] -split '@', 2
        $lines += @("  - name: unitrack-$name", "    newName: $package", "    digest: $digest")
    }
    Write-Text $file ($block.Replace($original, (($lines -join $newline) + $newline + $newline)))
    if ($Environment -eq 'Hosted') {
        $overlay = Join-Path $Directory 'k8s/overlays/hosted-supabase'
        $file = Join-Path $overlay 'kustomization.yaml'
        $original = Get-Content -LiteralPath $file -Raw
        $confirmed = $original.Replace('LOANS_DATABASE_SESSION_AFFINITY=unverified', 'LOANS_DATABASE_SESSION_AFFINITY=confirmed')
        $replicas = [regex]'(?m)(^        path: /spec/replicas\r?\n        value: )0(?=\r?$)'
        if ($confirmed -ceq $original -or $replicas.Matches($confirmed).Count -ne 1) {
            throw 'The hosted overlay is missing its inactive template settings.'
        }
        Write-Text $file ($replicas.Replace($confirmed, '${1}1'))
    }
    $rendered = Invoke-Tool kubectl @('kustomize', $overlay) 'Render release Kustomize overlay'
    foreach ($name in $script:services.Keys) {
        $deployment = @($rendered -split '(?m)^---\s*\r?\n' | Where-Object {
            $_ -match '(?m)^kind: Deployment\r?$' -and $_ -match "(?m)^  name: $name\r?$"
        })
        $escapedImage = [regex]::Escape($Images[$name])
        if ($deployment.Count -ne 1 -or $deployment[0] -notmatch "(?m)^  namespace: $Namespace\r?$" -or
            $deployment[0] -notmatch "(?m)^ +image: $escapedImage\r?$" -or
            ($Environment -eq 'Hosted' -and $deployment[0] -notmatch '(?m)^  replicas: 1\r?$') -or
            $deployment[0] -notmatch '(?m)^ +imagePullPolicy: Never\r?$') {
            throw "Rendered Deployment for $name does not match the release."
        }
        Write-Text (Join-Path $Directory "$name.yaml") ($deployment[0] + $newline)
    }
    if ($HostedBootstrap) {
        $dependencies = @($rendered -split '(?m)^---\s*\r?\n' | Where-Object {
            $_ -match '(?m)^kind: (?:ConfigMap|Service)\r?$'
        })
        if ($dependencies.Count -ne 6) { throw 'Expected two ConfigMaps and four Services in the hosted overlay.' }
        Write-Text (Join-Path $Directory 'dependencies.yaml') (($dependencies -join "---`n") + $newline)
    }
    Write-Text (Join-Path $Directory 'rendered.yaml') ($rendered + $newline)
}

function Read-ArchiveBlob($Archive, $Digest, $Name) {
    if ([string]$Digest -cnotmatch '^sha256:[a-f0-9]{64}$') { throw "Invalid $Name archive descriptor digest." }
    Invoke-Tool tar @('-xOf', $Archive, "blobs/sha256/$($Digest.Substring(7))") "Read $Name archive metadata" | ConvertFrom-Json
}

function Get-ArchiveConfigDigest($Archive, $Name, $ExpectedDigest) {
    $index = Invoke-Tool tar @('-xOf', $Archive, 'index.json') "Read $Name archive index" | ConvertFrom-Json
    $roots = @($index.manifests | Where-Object { -not $ExpectedDigest -or $_.digest -ceq $ExpectedDigest })
    if ($roots.Count -ne 1) { throw "Docker export does not identify a unique $Name image at the expected digest." }

    $descriptor = $roots[0]
    $manifest = Read-ArchiveBlob $Archive $descriptor.digest $Name
    if ($descriptor.mediaType -cin @('application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json')) {
        $platforms = @($manifest.manifests | Where-Object { $_.platform.os -ceq 'linux' -and $_.platform.architecture -ceq 'amd64' })
        if ($platforms.Count -ne 1) { throw "Expected one linux/amd64 manifest in the $Name archive." }
        $descriptor = $platforms[0]
        $manifest = Read-ArchiveBlob $Archive $descriptor.digest $Name
    }

    if ($descriptor.mediaType -cnotin @('application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json') -or
        [string]$manifest.config.digest -cnotmatch '^sha256:[a-f0-9]{64}$') {
        throw "Invalid image config digest in the $Name archive."
    }
    $manifest.config.digest
}

function Import-Backend($Name, $Reference, $Revision) {
    Invoke-Docker @('pull', '--platform', 'linux/amd64', $Reference) "Pull approved $Name digest" 600 | Out-Null
    $local = @(Invoke-Docker @('image', 'inspect', $Reference) "Inspect pulled $Name image" | ConvertFrom-Json)[0]
    Assert-ImageLabels $local.Config.Labels $Revision $Name
    if ($local.Os -cne 'linux' -or $local.Architecture -cne 'amd64' -or $Reference -cnotin $local.RepoDigests) {
        throw "Pulled $Name image differs from the approved digest or platform."
    }
    $leaf = 'unitrack-' + [guid]::NewGuid().ToString('N') + '.tar'
    $archive = Join-Path $scratch $leaf
    $remote = "/tmp/$leaf"
    $package, $digest = $Reference -split '@', 2
    Invoke-Docker @('image', 'save', '--output', $archive, $Reference) "Export $Name digest" 300 | Out-Null
    $configDigest = Get-ArchiveConfigDigest $archive $Name $digest
    try {
        Invoke-Tool minikube @('-p', 'minikube', 'cp', $archive, "minikube:$remote") "Transfer $Name image" 300 | Out-Null
        Invoke-Node "sudo ctr -n k8s.io images import --local --platform linux/amd64 --digests --base-name $package $remote" "Import $Name digest" 300 | Out-Null
        $runtime = Get-RuntimeImage $Reference
        if ($runtime.id -cne $configDigest) { throw "Imported $Name image config differs from the verified Docker image." }
        return $runtime
    } finally {
        try { Invoke-Node "sudo rm -f -- $remote" "Remove temporary $Name image archive" | Out-Null }
        catch { Write-Warning "Temporary Minikube archive cleanup failed for $Name." }
    }
}

function Get-LoadedBackend($Name, $Reference) {
    try { $runtime = Get-RuntimeImage $Reference }
    catch { return }
    $manifest = Invoke-Docker @('buildx', 'imagetools', 'inspect', '--raw', $Reference) "Read approved $Name manifest" | ConvertFrom-Json
    if ($manifest.mediaType -cnotin @('application/vnd.oci.image.manifest.v1+json', 'application/vnd.docker.distribution.manifest.v2+json')) {
        return # Use the existing archive checks to resolve a platform in an index.
    }
    if ([string]$manifest.config.digest -cnotmatch '^sha256:[a-f0-9]{64}$' -or $runtime.id -cne $manifest.config.digest) {
        throw "Loaded $Name image config differs from the approved manifest."
    }
    return $runtime
}

function New-HostedWebRecipe($Source, $Destination) {
    $dockerfile = Get-Content -LiteralPath (Join-Path $Source 'Dockerfile') -Raw
    $binding = '@tailwindcss/oxide-linux-x64-gnu'
    $lock = Get-Content -LiteralPath (Join-Path $Source 'package-lock.json') -Raw
    if ($lock -cmatch ('"node_modules/' + [regex]::Escape($binding) + '"\s*:\s*\{')) {
        $install = 'RUN npm ci --no-audit --no-fund'
        if ([regex]::Matches($dockerfile, '(?m)^' + [regex]::Escape($install) + '\r?$').Count -ne 1) {
            throw 'The approved Web dependency installation could not be selected uniquely.'
        }
        # Fail before Next.js can enter the Tailwind WASI fallback if npm skipped the locked native binding.
        $dockerfile = $dockerfile.Replace($install, "$install --include=optional && node -e `"require('$binding')`"")
    }
    $command = '    fi && npm run build --workspace=@unitrack/web'
    if ([regex]::Matches($dockerfile, '(?m)^' + [regex]::Escape($command) + '\r?$').Count -ne 1) {
        throw 'The approved Web build command could not be selected uniquely.'
    }
    # Compile the approved source in production mode using the supported Webpack CLI.
    Write-Text $Destination ($dockerfile.Replace($command, "$command -- --webpack"))
}

function Build-Web($Revision, $Reference) {
    $archive = Join-Path $scratch 'source.tar'
    $source = Join-Path $scratch 'source'
    New-Item -ItemType Directory $source | Out-Null
    Invoke-Tool git @('archive', '--format=tar', "--output=$archive", $Revision) 'Export approved Web source' 120 | Out-Null
    Invoke-Tool tar @('-xf', $archive, '-C', $source) 'Extract approved Web source' 120 | Out-Null
    $recipe = @()
    if ($Environment -eq 'Hosted') {
        $file = Join-Path $scratch 'Hosted-Web.Dockerfile'
        New-HostedWebRecipe $source $file
        $recipe = @('--progress=plain', '--file', $file)
    }
    Invoke-Docker (@('build', '--platform', 'linux/amd64', '--target', 'web') + $recipe + @('--build-arg', 'NEXT_PUBLIC_SUPABASE_URL',
        '--build-arg', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '--label', "org.opencontainers.image.source=https://github.com/$script:repository",
        '--label', "org.opencontainers.image.revision=$Revision", '--label', 'org.opencontainers.image.title=UniTrack web',
        '--tag', $Reference, $source)) 'Build local Web image' 1200 -WebBuildProgress:($Environment -eq 'Hosted') | Out-Null
    $local = @(Invoke-Docker @('image', 'inspect', $Reference) 'Inspect local Web image' | ConvertFrom-Json)[0]
    Assert-ImageLabels $local.Config.Labels $Revision 'web'
    if ($local.Os -cne 'linux' -or $local.Architecture -cne 'amd64') { throw 'Unexpected Web image platform.' }
    $verifier = Get-Content -LiteralPath "$source/.github/scripts/verify-runtime-image.cjs" -Raw
    Invoke-Docker @('run', '--rm', '--network', 'none', '-i', '--entrypoint', 'node', $Reference, '-', 'web') 'Verify offline Web runtime' 60 $verifier | Out-Null
    $webArchive = Join-Path $scratch 'web.tar'
    Invoke-Docker @('image', 'save', '--output', $webArchive, $Reference) 'Export verified Web image' 300 | Out-Null
    $descriptorDigest = $local.Descriptor.digest
    $configDigest = Get-ArchiveConfigDigest $webArchive 'web' $descriptorDigest
    # Earlier Docker versions report the config digest as Id without a descriptor.
    if (-not $descriptorDigest -and $local.Id -cne $configDigest) {
        throw 'Web archive config differs from the verified local build.'
    }
    Invoke-Tool minikube @('-p', 'minikube', 'image', 'load', $webArchive, '--pull=false') 'Load local Web image' 300 | Out-Null
    $runtime = Get-RuntimeImage "docker.io/library/$Reference"
    if ($runtime.id -cne $configDigest) { throw 'Imported Web image config differs from the verified local build.' }
    return $runtime
}

function Restore-Deployment($Name, $Snapshot, $Intended, $Diagnostics) {
    $oldImage = (Get-App $Snapshot.deployment).image
    $current = Get-Deployment $Name
    $currentImage = (Get-App $current).image
    if ($current.metadata.uid -cne $Snapshot.deployment.metadata.uid -or
        -not (Test-SameSpec $Snapshot.deployment $current $currentImage) -or
        $currentImage -cnotin @($oldImage, $Intended)) {
        throw "$Name changed independently. Refusing to overwrite its current configuration."
    }
    $runtime = Get-RuntimeImage $oldImage
    if ($runtime.id -cne $Snapshot.runtime.id) { throw "Previous $Name image identity is no longer available." }
    if ($currentImage -cne $oldImage) { Set-DeploymentImage $Name $current $oldImage }
    Assert-Rollout $Name $Snapshot.deployment $oldImage $runtime $Diagnostics $Snapshot.podRestarts
}

function Save-Report($Path, $Report) {
    $destination = Join-Path $Path 'deployment.json'
    $temporary = Join-Path $Path 'deployment.tmp'
    Write-Text $temporary (ConvertTo-Json -InputObject $Report -Depth 12)
    if ([IO.File]::Exists($destination)) {
        [IO.File]::Replace($temporary, $destination, [NullString]::Value)
    } else {
        [IO.File]::Move($temporary, $destination)
    }
}

function Get-SafeFailure($Failure) {
    if ($Failure.Exception.WasThrownFromThrowStatement) { return $Failure.Exception.Message }
    return 'Unexpected verification or tooling error. Native output is suppressed.'
}


function Assert-AuthReachable {
    $pods = Invoke-Kube @('get', 'pods', '-l', 'app.kubernetes.io/name=web', '-o', 'json') 'Find Web Pod for Auth reachability' | ConvertFrom-Json
    $pod = $pods.items | Where-Object {
        -not $_.metadata.deletionTimestamp -and @($_.status.conditions | Where-Object {
            $_.type -eq 'Ready' -and $_.status -eq 'True'
        }).Count -eq 1
    } | Select-Object -First 1
    if (-not $pod) { throw 'No Ready Web Pod is available to check Auth reachability.' }
    $probe = "fetch(new URL('/auth/v1/health',process.argv[1]),{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>process.exit([200,401,403].includes(r.status)?0:1)).catch(()=>process.exit(1))"
    $action = if ($Environment -eq 'Hosted') { 'Check Web Pod route to hosted Auth' } else { 'Check Web Pod route to isolated Auth' }
    Invoke-Kube @('exec', "pod/$($pod.metadata.name)", '-c', 'app', '--', 'node', '-e', $probe, $env:NEXT_PUBLIC_SUPABASE_URL) $action | Out-Null
}

function Invoke-UniTrackDeployment {
    [CmdletBinding()]
    param(
        [switch]$Apply,
        [ValidateSet('Local', 'Hosted')][string]$Environment = 'Local',
        [string]$HostedProjectRef,
        [string]$HostedPoolerHost,
        [switch]$ConfirmHostedPrerequisites,
        [switch]$HostedBootstrap,
        [string]$ReleasePath = (Join-Path $PSScriptRoot 'releases/step4c1.json'),
        [string]$Namespace = 'unitrack',
        [string]$DockerContext = 'desktop-linux',
        [string]$ReportRoot = (Join-Path ([IO.Path]::GetTempPath()) 'unitrack-deployments'),
        [ValidateRange(30, 600)][int]$RolloutSeconds = 120
    )
    $ErrorActionPreference = 'Stop'
    trap { throw (Get-SafeFailure $_) }
    $expectedNamespace = if ($Environment -eq 'Hosted') { 'unitrack-hosted' } else { 'unitrack' }
    if (-not $PSBoundParameters.ContainsKey('Namespace')) { $Namespace = $expectedNamespace }
    if ($Namespace -cne $expectedNamespace) { throw "Only the $expectedNamespace namespace is supported." }
    if ($Environment -eq 'Hosted') {
        if (-not $PSBoundParameters.ContainsKey('ReleasePath') -or -not $ConfirmHostedPrerequisites) {
            throw 'Hosted mode requires an explicit audited release and confirmation of hosted prerequisites.'
        }
    } elseif ($HostedProjectRef -or $HostedPoolerHost -or $ConfirmHostedPrerequisites -or $HostedBootstrap) {
        throw 'Hosted parameters require explicit Hosted environment selection.'
    }
    $tools = @('git', 'kubectl', 'minikube', 'docker', 'tar', 'curl')
    if ($Environment -eq 'Hosted') { $tools += 'node' }
    $missing = $tools | Where-Object {
        -not (Get-Command $_ -CommandType Application -ErrorAction SilentlyContinue)
    }
    if ($missing) { throw "Missing required tools: $($missing -join ', ')." }
    $release = Read-Release $ReleasePath
    if ($Environment -eq 'Hosted' -and $release.LegacyPublic) { throw 'Hosted mode requires an audited public release.' }
    $authProfile = if ($Environment -eq 'Hosted') { 'hosted-auth' } else { 'local-auth' }
    Write-Host "Context minikube | namespace $Namespace | environment $Environment | mode $(if ($Apply) { 'Apply' } else { 'Dry run' })"
    Write-Host "Approved source $($release.revision) | CI run $($release.runId) attempt $($release.attempt)"
    $id = [guid]::NewGuid().ToString('N')
    $images = [ordered]@{
        users = $release.images.users
        equipment = $release.images.equipment
        loans = $release.images.loans
        web = "unitrack-web:$authProfile-$($release.revision.Substring(0, 12))-$id"
    }
    foreach ($name in $script:services.Keys) { Write-Host "$name -> $($images[$name])" }
    if ($HostedBootstrap) {
        Write-Host 'Plan: validate and preload approved images, then retain manifests for a separately authorized first deployment.'
    } else {
        Write-Host 'Plan: validate release and rollback images, preload backend digests, build Web, then patch and verify Users, Equipment, Loans, and Web.'
    }
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $scratch = Join-Path $tempRoot "unitrack-deploy-$id"
    $mutex = $null
    $locked = $false
    $scratchCreated = $false
    try {
        if ($Apply) {
            $mutex = New-Object Threading.Mutex($false, 'UniTrack-Minikube-Deployment')
            try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
            if (-not $locked) { throw 'A UniTrack deployment is already running on this workstation.' }
        }
        New-Item -ItemType Directory $scratch | Out-Null
        $scratchCreated = $true
        $checks = @(
            { New-ReleaseOverlay $scratch $images }

            { Assert-Target }
            { Assert-AuthConfiguration }
            { Invoke-Tool git @('merge-base', '--is-ancestor', $release.revision, 'refs/remotes/origin/main') 'Verify approved revision is present on origin/main' | Out-Null }
            { Assert-CiRelease $release }
            {
                $endpoint = Invoke-Docker @('context', 'inspect', $DockerContext, '--format', '{{.Endpoints.docker.Host}}') 'Check workstation Docker endpoint'
                if ($endpoint -cnotmatch '^(?:npipe|unix)://') { throw 'The selected Docker context must use a local named pipe or Unix socket.' }
                $driver = Invoke-Docker @('info', '--format', '{{json .DriverStatus}}') 'Check Docker daemon and containerd image store'
                if ($driver -notmatch 'io\.containerd\.snapshotter\.v1') { throw 'The selected Docker daemon must use the containerd image store.' }
            }
            { Assert-RegistryRelease $release }
        )
        $preflightErrors = foreach ($check in $checks) {
            try { & $check } catch { Get-SafeFailure $_ }
        }
        if ($preflightErrors) { throw ('Preflight failed:' + [Environment]::NewLine + ($preflightErrors -join [Environment]::NewLine)) }
        if ($Environment -eq 'Hosted') {
            Assert-OriginalHostedProject $release.revision
            Assert-HostedSecrets
            $authProbe = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'check-hosted-auth.cjs') -Raw
            Invoke-Tool node @('-e', $authProbe, $env:NEXT_PUBLIC_SUPABASE_URL) 'Verify hosted Auth public key and TLS' 15 $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY | Out-Null
        }
        if ($HostedBootstrap) {
            if (Invoke-Kube @('get', 'deployments', '-o', 'name') 'Check hosted namespace is empty of Deployments') {
                throw 'Hosted bootstrap requires a namespace without Deployments.'
            }
            Invoke-Kube @('apply', '--dry-run=server', '--validate=strict', '-f', (Join-Path $scratch 'rendered.yaml')) 'Validate hosted bootstrap manifest' | Out-Null
        }
        $snapshots = @{}
        $previous = [ordered]@{}
        $previousWarnings = [ordered]@{}
        foreach ($name in $script:services.Keys) {
            if ($HostedBootstrap) { break }
            $deployment = Get-Deployment $name
            $oldImage = (Get-App $deployment).image
            $runtime = Get-RuntimeImage $oldImage
            $previousWarnings[$name] = @{}
            $previous[$name] = Assert-Rollout $name $deployment $oldImage $runtime $previousWarnings[$name]
            $snapshots[$name] = @{ deployment = $deployment; runtime = $runtime; podRestarts = $previous[$name].podRestarts }
            $fresh = Get-Deployment $name
            if ($fresh.metadata.uid -cne $deployment.metadata.uid -or $fresh.metadata.generation -ne $deployment.metadata.generation) {
                throw "$name changed during preflight."
            }
            $manifest = Join-Path $scratch "$name.yaml"
            $candidate = Invoke-Kube @('apply', '--dry-run=server', '--validate=strict', '-f', $manifest, '-o', 'json') "Validate rendered $name Deployment" | ConvertFrom-Json
            if ((Get-App $candidate).image -cne $images[$name] -or -not (Test-SameSpec $fresh $candidate $images[$name])) {
                throw "The rendered $name overlay differs from the live spec beyond the image. Reconcile its local configuration first."
            }
            Set-DeploymentImage $name $fresh $images[$name] -DryRun
        }
        if (-not $HostedBootstrap) { Assert-AuthReachable }
        if (-not $Apply) {
            Write-Host 'Dry run passed. Release and server dry-run checks passed.'
            return
        }
        $authorization = if ($HostedBootstrap) { "PREPARE minikube/$Namespace" } else { "DEPLOY minikube/$Namespace" }
        if ((Read-Host "Type $authorization to authorize this operation") -cne $authorization) {
            throw 'Deployment authorization was not given.'
        }
        $reportPath = Join-Path ([IO.Path]::GetFullPath($ReportRoot)) $id
        New-Item -ItemType Directory -Force $reportPath | Out-Null
        Copy-Item -LiteralPath "$scratch/k8s", "$scratch/rendered.yaml" -Destination $reportPath -Recurse
        if ($HostedBootstrap) {
            foreach ($manifest in @('dependencies', 'users', 'equipment', 'loans', 'web')) {
                Copy-Item -LiteralPath (Join-Path $scratch "$manifest.yaml") -Destination $reportPath
            }
        }
        $report = [ordered]@{
            context = 'minikube'; namespace = $Namespace; environment = $Environment; startedAtUtc = [DateTime]::UtcNow.ToString('o')
            revision = $release.revision; runId = $release.runId; attempt = $release.attempt
            images = $images; previous = $previous; rollout = [ordered]@{}; rollback = [ordered]@{}
            warnings = @{ previous = $previousWarnings; rollout = [ordered]@{}; rollback = [ordered]@{} }
            status = 'preloading'
        }
        Save-Report $reportPath $report
        Write-Host "Deployment report: $reportPath"
        $attempted = New-Object 'Collections.Generic.List[string]'
        $stage = 'target recheck'
        try {
            Assert-Target
            $loaded = @{}
            foreach ($name in @('users', 'equipment', 'loans')) {
                $stage = "$name preload"
                if ($Environment -eq 'Hosted') { $loaded[$name] = Get-LoadedBackend $name $images[$name] }
                if ($loaded[$name]) { Write-Host "Reusing verified $name image in Minikube." }
                else { $loaded[$name] = Import-Backend $name $images[$name] $release.revision }
            }
            $stage = 'Web build and preload'
            $loaded.web = Build-Web $release.revision $images.web
            if ($HostedBootstrap) {
                $report.status = 'prepared'
                Write-Host 'Images prepared. Use the retained manifests only after provisioning is authorized.'
                return
            }
            $stage = 'target and rollback image recheck'
            Assert-Target
            foreach ($name in $script:services.Keys) {
                $old = $previous[$name]
                if ((Get-RuntimeImage $old.image).id -cne $old.runtimeId) {
                    throw "Previous $name image identity changed during preload."
                }
            }
            foreach ($name in $script:services.Keys) {
                $stage = "$name rollout"
                $snapshot = $snapshots[$name]
                $current = Get-Deployment $name
                if ($current.metadata.uid -cne $snapshot.deployment.metadata.uid -or
                    $current.metadata.generation -ne $snapshot.deployment.metadata.generation -or
                    (Get-App $current).image -cne (Get-App $snapshot.deployment).image) {
                    throw "$name changed after preflight."
                }
                $report.warnings.rollout[$name] = @{}
                if ((Get-App $current).image -cne $images[$name]) {
                    $attempted.Add($name)
                    $report.status = 'rolling-out'
                    $report.inFlight = $name
                    Save-Report $reportPath $report
                    Set-DeploymentImage $name $current $images[$name]
                }
                $report.rollout[$name] = Assert-Rollout $name $snapshot.deployment $images[$name] $loaded[$name] $report.warnings.rollout[$name] $snapshot.podRestarts
                $report.inFlight = $null
                Save-Report $reportPath $report
                Write-Host "$name verified."
            }
            $report.status = 'deployed'
        } catch {
            $report.failureStage = $stage
            $report.failure = Get-SafeFailure $_
            $report.status = 'failed-before-patch'
            if ($attempted.Count) {
                $report.status = 'rolled-back'
                for ($index = $attempted.Count - 1; $index -ge 0; $index--) {
                    $name = $attempted[$index]
                    try {
                        $report.warnings.rollback[$name] = @{}
                        $report.rollback[$name] = Restore-Deployment $name $snapshots[$name] $images[$name] $report.warnings.rollback[$name]
                    } catch {
                        $report.rollback[$name] = @{ error = (Get-SafeFailure $_) }
                        $report.status = 'rollback-incomplete'
                    }
                }
            }
            throw "Deployment failed at $stage. Status: $($report.status). See $reportPath."
        } finally {
            $report.finishedAtUtc = [DateTime]::UtcNow.ToString('o')
            try { Save-Report $reportPath $report }
            catch { Write-Warning 'Could not write the final deployment report. Verify the live state before reusing the overlay.' }
        }
        Write-Host 'Deployment completed. Use the retained release overlay for subsequent reconciliation.'
    } finally {
        if ($scratchCreated -and (Test-Path -LiteralPath $scratch)) {
            $resolved = (Resolve-Path -LiteralPath $scratch).ProviderPath
            if ($resolved -eq [IO.Path]::GetFullPath($scratch) -and
                [IO.Path]::GetDirectoryName($resolved) -eq $tempRoot.TrimEnd([IO.Path]::DirectorySeparatorChar)) {
                Remove-Item -LiteralPath $resolved -Recurse -Force
            }
        }
        if ($locked) { $mutex.ReleaseMutex() }
        if ($mutex) { $mutex.Dispose() }
    }
}

Export-ModuleMember -Function Invoke-UniTrackDeployment

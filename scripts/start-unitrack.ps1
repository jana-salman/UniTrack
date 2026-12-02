[CmdletBinding()]
param([switch]$Stop, [switch]$ForwardOnly, [string]$CaCertificatePath)

$ErrorActionPreference = 'Stop'
if ($Stop -and $ForwardOnly) { throw 'Choose either -Stop or -ForwardOnly.' }
$startupModule = Import-Module (Join-Path $PSScriptRoot 'MinikubeDeployment.psm1') -PassThru -Force
$startupOptions = @{ Stop = $Stop; ForwardOnly = $ForwardOnly; Ca = $CaCertificatePath }

& $startupModule {
    param($options)

    $Namespace = 'unitrack-hosted'
    $Environment = 'Hosted'
    $DockerContext = 'desktop-linux'
    $HostedProjectRef = 'bnyvdjkbqpmhmalbosfv'
    $HostedPoolerHost = 'aws-0-eu-west-1.pooler.supabase.com'
    $RolloutSeconds = 120
    $names = @('users', 'equipment', 'loans', 'web')
    $releasePath = Join-Path $script:root 'scripts/releases/sprint3-final.json'
    $stateRoot = Join-Path $env:LOCALAPPDATA 'UniTrack/startup'
    $reportRoot = Join-Path ([IO.Path]::GetTempPath()) 'unitrack-deployments'
    $renderRoot = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-start-render-' + [guid]::NewGuid())
    $forwardArgs = @('--context=minikube', '--namespace=unitrack-hosted', 'port-forward', '--address', '127.0.0.1', 'service/web', '4301:3000')

    function Confirm-StartupAction($Phrase) {
        if ((Read-Host "Type $Phrase to continue") -cne $Phrase) { throw 'Operation was not authorized.' }
    }

    function Get-StartupObject($Kind, $Name) {
        $json = Invoke-Kube @('get', $Kind, $Name, '--ignore-not-found', '-o', 'json') "Inspect $Kind/$Name"
        if ($json) { $json | ConvertFrom-Json }
    }

    function Read-StartupState($Name) {
        $path = Join-Path $stateRoot "$Name.json"
        if (Test-Path -LiteralPath $path) { Get-Content -LiteralPath $path -Raw | ConvertFrom-Json }
    }

    function Save-StartupState($Name, $Value) {
        New-Item -ItemType Directory -Force $stateRoot | Out-Null
        Write-Text (Join-Path $stateRoot "$Name.json") ($Value | ConvertTo-Json -Compress)
    }

    function Get-StartupForward($Id) {
        $p = Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$Id)"
        if ($p.Name -ieq 'kubectl.exe' -and $p.ExecutablePath -ieq (Get-Command kubectl.exe -CommandType Application).Source -and
            $p.CommandLine -match '(?:^|\s)port-forward\s' -and
            $p.CommandLine -match '(?:^|\s)--context(?:=|\s+)minikube(?:\s|$)' -and
            $p.CommandLine -match '(?:^|\s)(?:--namespace(?:=|\s+)|-n\s+)unitrack-hosted(?:\s|$)' -and
            $p.CommandLine -match '(?:^|\s)--address(?:=|\s+)127\.0\.0\.1(?:\s|$)' -and
            $p.CommandLine -match '(?:^|\s)service/web\s+4301:3000\s*$') { $p }
    }

    function Stop-StartupForward {
        $saved = Read-StartupState 'port-forward'
        if ($saved) {
            $p = Get-StartupForward $saved.id
            if ($p -and $p.CreationDate.ToUniversalTime().ToString('o') -ceq $saved.started) {
                Stop-Process -Id $p.ProcessId
            }
            Remove-Item -LiteralPath (Join-Path $stateRoot 'port-forward.json')
        }
        Write-Host 'Launcher-owned port-forward stopped. Cluster workloads remain running.'
    }

    function Start-StartupForward {
        $listeners = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
            Where-Object Port -eq 4301)
        if ($listeners.Count) {
            $owners = @(Get-NetTCPConnection -LocalPort 4301 -State Listen)
            if ($owners.Count -ne $listeners.Count -or
                @($owners | Where-Object { $_.LocalAddress -cne '127.0.0.1' -or -not (Get-StartupForward $_.OwningProcess) }).Count) {
                throw 'Port 4301 already has a listener that was not recognized as the hosted Web forward.'
            }
        } else {
            New-Item -ItemType Directory -Force $stateRoot | Out-Null
            $errorLog = Join-Path $stateRoot 'port-forward.stderr.log'
            $p = Start-Process -FilePath (Get-Command kubectl.exe -CommandType Application).Source -ArgumentList $forwardArgs -PassThru -WindowStyle Hidden -RedirectStandardError $errorLog
            try {
                $owned = Get-StartupForward $p.Id
                if (-not $owned) { throw "Could not confirm the hosted Web port-forward process. See $errorLog." }
                Save-StartupState 'port-forward' @{ id = $p.Id; started = $owned.CreationDate.ToUniversalTime().ToString('o') }
            } catch {
                if (-not $p.HasExited) { $p.Kill() }
                throw
            }
        }
        try {
            foreach ($path in 'health', 'login') {
                $code = Invoke-Tool curl.exe @('--disable', '--noproxy', '*', '--retry', '5', '--retry-connrefused', '--retry-delay', '1',
                    '-fsS', '--max-time', '3', '-o', 'NUL', '-w', '%{http_code}', "http://localhost:4301/$path") "Verify hosted /$path"
                if ($code -cne '200') { throw 'Unexpected hosted Web response.' }
            }
        } catch {
            if ($owned) {
                Stop-StartupForward
                throw "Hosted Web did not respond through the new port-forward. See $errorLog."
            }
            throw
        }
    }

    function Restore-StartupForward {
        Assert-Target
        Start-StartupForward
        Write-Host 'UniTrack is ready at http://localhost:4301'
    }

    function Assert-StartupStorage {
        $settingsFile = Join-Path $env:APPDATA 'Docker/settings-store.json'
        $dockerRoot = Join-Path $env:LOCALAPPDATA 'Docker/wsl'
        if (Test-Path -LiteralPath $settingsFile) {
            $settings = Get-Content -LiteralPath $settingsFile -Raw | ConvertFrom-Json
            if ($settings.diskImageLocation) { $dockerRoot = $settings.diskImageLocation }
            elseif ($settings.dataFolder) { $dockerRoot = $settings.dataFolder }
        }
        $disk = @(Get-ChildItem -LiteralPath $dockerRoot -File -Filter docker_data.vhdx -Recurse)
        if ($disk.Count -ne 1) { throw 'Could not locate a unique Docker Desktop WSL data disk.' }
        if ($disk[0].Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Docker data disk is redirected.' }
        for ($dir = $disk[0].Directory; $dir; $dir = $dir.Parent) {
            if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Docker storage is redirected.' }
        }
        foreach ($drive in (@($env:SystemDrive, $disk[0].Directory.Root.FullName.TrimEnd('\')) | Select-Object -Unique)) {
            try { $volume = Get-BitLockerVolume -MountPoint $drive -ErrorAction Stop }
            catch { throw 'Run startup in elevated PowerShell as the same Docker user so BitLocker can be verified.' }
            if ($volume.ProtectionStatus -ne 'On' -or $volume.EncryptionPercentage -ne 100) {
                throw 'Windows and Docker storage must use fully encrypted drives with BitLocker Protection On.'
            }
        }
    }

    function Get-LoansBinding($Cluster, $Secret, $Ca) {
        "$($Cluster.metadata.uid):$($Secret.metadata.uid):$($Secret.metadata.resourceVersion):$($Ca.metadata.uid):$($Ca.metadata.resourceVersion)"
    }

    function Assert-StartupBinding {
        $actual = Get-LoansBinding (Get-StartupObject namespace $Namespace) (Get-StartupObject secret 'unitrack-loans-db') (Get-StartupObject configmap 'unitrack-hosted-db-ca')
        if ($actual -cne $binding) { throw 'The hosted namespace, Loans Secret or CA changed. Run startup again to verify the new binding.' }
    }

    function Test-StartupLoans($Secret, $Ca) {
        Confirm-StartupAction 'CONFIRM SUPABASE SESSION POOLER ON 5432'
        $directory = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-loans-' + [guid]::NewGuid())
        $caFile = Join-Path $directory 'root.crt'
        $sqlFile = Join-Path $directory 'probe.sql'
        $image = 'docker.io/library/postgres@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9'
        try {
            if ($directory.Contains(',')) { throw 'The Docker probe requires a temporary path without commas.' }
            New-Item -ItemType Directory $directory | Out-Null
            $sql = Invoke-Tool git @('show', 'f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f:database/verification/hosted-loans-session-read-only.sql') 'Read reviewed Loans probe'
            Write-Text $sqlFile $sql
            Write-Text $caFile $Ca.data.'root.crt'
            try { Invoke-Docker @('image', 'inspect', $image, '--format', '{{.Id}}') 'Find pinned PostgreSQL client' | Out-Null }
            catch { Invoke-Docker @('pull', '--platform', 'linux/amd64', $image) 'Fetch pinned PostgreSQL client' 300 | Out-Null }
            $uri = [uri][Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Secret.data.DATABASE_URL))
            $password = [Uri]::UnescapeDataString(($uri.UserInfo -split ':', 2)[1])
            if ($password -match '[\r\n\x00]') { throw 'The Loans password contains unsupported control characters.' }
            $inputLine = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($password)) + [char]10
            # Pass the exact Secret password over stdin, never in Docker arguments or container configuration.
            $shell = 'IFS= read -r encoded || exit 1; PGPASSWORD=$(printf %s "$encoded" | base64 -d) || exit 1; export PGPASSWORD; exec psql "$@"'
            $arguments = @('run', '--rm', '-i', '--pull=never', '--platform', 'linux/amd64', '--entrypoint', 'sh',
                '--mount', "type=bind,source=$caFile,target=/root.crt,readonly", '--mount', "type=bind,source=$sqlFile,target=/probe.sql,readonly",
                '--env', 'PGSSLMODE=verify-full', '--env', 'PGSSLROOTCERT=/root.crt', '--env', 'PGCONNECT_TIMEOUT=10',
                $image, '-c', $shell, 'unitrack-loans-probe', '-X', '-w', '-qAt', '-v', 'ON_ERROR_STOP=1',
                '-h', $HostedPoolerHost, '-p', '5432', '-U', "unitrack_loans_runtime.$HostedProjectRef", '-d', 'postgres', '-f', '/probe.sql')
            foreach ($session in 1, 2) {
                if ((Invoke-Docker $arguments "Verify Loans TLS, login and session evidence ($session/2)" 30 $inputLine) -cne 't|t|t') {
                    throw 'Loans session verification did not pass all three checks.'
                }
            }
        } finally {
            foreach ($file in $caFile, $sqlFile, $directory) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file } }
        }
    }

    function New-StartupSecret($Name, $Key, $Value) {
        $manifest = @{
            apiVersion = 'v1'; kind = 'Secret'; type = 'Opaque'
            metadata = @{ name = $Name; namespace = $Namespace }
            stringData = @{ $Key = $Value }
        } | ConvertTo-Json -Depth 4 -Compress
        Invoke-Tool kubectl @('--context=minikube', "--namespace=$Namespace", 'create', '-f', '-', '-o', 'name') "Create $Name" 30 $manifest | Out-Null
    }

    function Get-StartupPlan($Deployments, $Release) {
        $gap = $false
        $update = $false
        foreach ($name in $names) {
            $deployment = $Deployments[$name]
            if (-not $deployment) { $gap = $true; continue }
            if ($gap) { throw 'Existing hosted Deployments are out of bootstrap order.' }
            $app = Get-App $deployment
            if ($deployment.spec.replicas -ne 1) { throw "Unexpected replica count for $name." }
            if ($name -eq 'web') {
                if ($app.image -cnotmatch ('^unitrack-web:hosted-auth-' + $Release.revision.Substring(0, 12) + '-[a-f0-9]{32}$')) { $update = $true }
            } elseif ($app.image -cne $Release.images.$name) { $update = $true }
        }
        $missing = @($names | Where-Object { -not $Deployments[$_] })
        if ($update -and $missing.Count) { throw 'Finish or recover the existing partial release before updating it.' }
        @{ missing = $missing; update = $update }
    }

    function Read-StartupPublishableKey {
        $entry = Read-Host 'Enter the approved Supabase publishable key' -AsSecureString
        try {
            $key = [Net.NetworkCredential]::new('', $entry).Password.Trim()
            if (-not $key) { throw 'The publishable key is required.' }
            return $key
        } finally { $entry.Dispose() }
    }

    function Invoke-StartupRelease {
        param([switch]$Bootstrap)
        Confirm-StartupAction 'CONFIRM HOSTED DATABASE PREREQUISITES'
        $origin = "https://$HostedProjectRef.supabase.co"
        $priorUrl = $env:NEXT_PUBLIC_SUPABASE_URL
        $priorKey = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
        try {
            if ($priorUrl -cnotin @($origin, "$origin/") -or [string]::IsNullOrWhiteSpace($priorKey)) {
                $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = Read-StartupPublishableKey
            }
            $env:NEXT_PUBLIC_SUPABASE_URL = $origin
            Assert-AuthConfiguration
            $parameters = @{
                Environment = 'Hosted'; HostedProjectRef = $HostedProjectRef; HostedPoolerHost = $HostedPoolerHost
                ConfirmHostedPrerequisites = $true; ReleasePath = $releasePath; ReportRoot = $reportRoot; HostedBootstrap = $Bootstrap
            }
            Assert-StartupBinding
            Invoke-UniTrackDeployment @parameters
            Assert-StartupBinding
            if (-not $Bootstrap) {
                Write-Host 'Hosted Loans reconciles overdue equipment on startup and every minute. Confirm the coordinated rollout before authorizing DEPLOY.'
            }
            Invoke-UniTrackDeployment @parameters -Apply
        } finally {
            $env:NEXT_PUBLIC_SUPABASE_URL = $priorUrl
            $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $priorKey
        }
    }

    function Find-StartupReport($Release) {
        if (-not (Test-Path -LiteralPath $reportRoot)) { return }
        foreach ($dir in (Get-ChildItem -LiteralPath $reportRoot -Directory | Sort-Object LastWriteTime -Descending)) {
            try { $r = Get-Content -LiteralPath (Join-Path $dir.FullName 'deployment.json') -Raw | ConvertFrom-Json } catch { continue }
            if ($r.status -cne 'prepared' -or $r.context -cne 'minikube' -or $r.namespace -cne $Namespace -or $r.environment -cne 'Hosted' -or
                $r.revision -cne $Release.revision -or [string]$r.runId -cne [string]$Release.runId -or $r.attempt -ne $Release.attempt -or
                $r.images.web -cnotmatch ('^unitrack-web:hosted-auth-' + $Release.revision.Substring(0, 12) + '-[a-f0-9]{32}$')) { continue }
            if (@($names | Where-Object { $_ -ne 'web' -and $r.images.$_ -cne $Release.images.$_ }).Count) { continue }
            if (@((@('dependencies') + $names) | Where-Object { -not (Test-Path -LiteralPath (Join-Path $dir.FullName "$_.yaml") -PathType Leaf) }).Count) { continue }
            return @{ directory = $dir.FullName; images = $r.images }
        }
    }

    function Get-StartupImageReference($Name, $Image) {
        if ($Name -eq 'web') { "docker.io/library/$Image" } else { $Image }
    }

    function Repair-StartupImages($Images, $Release) {
        $missingImages = @(foreach ($name in $names) {
            try { Get-RuntimeImage (Get-StartupImageReference $name $Images[$name]) | Out-Null }
            catch { $name }
        })
        if (-not $missingImages.Count) { return }
        Assert-StartupBinding
        Invoke-Tool git @('merge-base', '--is-ancestor', $Release.revision, 'refs/remotes/origin/main') 'Verify approved release ancestry' | Out-Null
        Assert-CiRelease $Release
        Assert-RegistryRelease $Release
        $driver = Invoke-Docker @('info', '--format', '{{json .DriverStatus}}') 'Check Docker containerd image store'
        if ($driver -notmatch 'io\.containerd\.snapshotter\.v1') { throw 'Enable the Docker Desktop containerd image store.' }
        Write-Host "Missing Minikube images: $($missingImages -join ', ')."
        Confirm-StartupAction 'PREPARE minikube/unitrack-hosted'
        $scratch = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-start-images-' + [guid]::NewGuid())
        $priorUrl = $env:NEXT_PUBLIC_SUPABASE_URL
        $priorKey = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
        try {
            if ($missingImages -contains 'web') {
                $env:NEXT_PUBLIC_SUPABASE_URL = "https://$HostedProjectRef.supabase.co"
                $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = Read-StartupPublishableKey
                Assert-AuthConfiguration
                $authProbe = Get-Content -LiteralPath (Join-Path $script:root 'scripts/check-hosted-auth.cjs') -Raw
                Invoke-Tool node @('-e', $authProbe, $env:NEXT_PUBLIC_SUPABASE_URL) 'Verify hosted Auth public key and TLS' 15 $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY | Out-Null
            }
            New-Item -ItemType Directory $scratch | Out-Null
            foreach ($name in $missingImages) {
                Assert-StartupBinding
                if ($name -eq 'web') { Build-Web $Release.revision $Images.web | Out-Null }
                else { Import-Backend $name $Images[$name] $Release.revision | Out-Null }
            }
        } finally {
            $env:NEXT_PUBLIC_SUPABASE_URL = $priorUrl
            $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $priorKey
            Remove-StartupScratch $scratch
        }
    }

    function Remove-StartupScratch($Path) {
        if (Test-Path -LiteralPath $Path) {
            $resolved = (Resolve-Path -LiteralPath $Path).ProviderPath
            if ($resolved -cne [IO.Path]::GetFullPath($Path) -or
                [IO.Path]::GetDirectoryName($resolved) -cne ([IO.Path]::GetTempPath()).TrimEnd('\')) {
                throw 'Unexpected startup scratch path.'
            }
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }

    function Invoke-Startup {
        foreach ($tool in 'docker', 'minikube', 'kubectl', 'git', 'node', 'tar', 'curl.exe') {
            if (-not (Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) { throw "Install or put $tool on PATH first." }
        }
        $endpoint = Invoke-Tool docker @('context', 'inspect', $DockerContext, '--format', '{{.Endpoints.docker.Host}}') 'Verify local Docker context'
        if ($endpoint -cnotmatch '^npipe:') { throw 'Use the Windows Docker Desktop Linux context.' }
        try { $platform = Invoke-Docker @('info', '--format', '{{.OSType}}/{{.Architecture}}') 'Check Docker engine' }
        catch { throw 'Start Docker Desktop, wait for its Linux engine, and retry.' }
        if ($platform -cnotmatch '^linux/(x86_64|amd64)$') { throw 'The approved release requires Linux amd64.' }
        Assert-StartupStorage
        $saved = Read-StartupState 'loans-evidence'
        # Reading the field from kubeconfig succeeds even when no context is selected.
        $contextQuery = @('config', 'view', '-o', 'jsonpath={.current-context}')
        $currentContext = Invoke-Tool kubectl $contextQuery 'Read startup Kubernetes context'
        $status = minikube -p minikube status --output=json 2>$null
        $running = $false
        if ($LASTEXITCODE -eq 0 -and $status) {
            $profile = ($status -join [char]10) | ConvertFrom-Json
            $running = $profile.Host -eq 'Running' -and $profile.APIServer -eq 'Running' -and $profile.Kubeconfig -eq 'Configured'
        }
        if (-not $running) {
            if ((Invoke-Tool docker @('context', 'show') 'Check default Docker context') -cne $DockerContext) { throw 'Select Docker context desktop-linux before starting Minikube.' }
            $keepContext = @(if ($currentContext -and $currentContext -cne 'minikube') { '--keep-context' })
            minikube -p minikube start --driver=docker --container-runtime=containerd @keepContext
            if ($LASTEXITCODE -ne 0) { throw 'Minikube could not start.' }
        }
        if (-not $currentContext -and -not (Invoke-Tool kubectl $contextQuery 'Read startup Kubernetes context')) {
            Invoke-Tool kubectl @('config', 'use-context', 'minikube') 'Select the existing Minikube context' | Out-Null
        }
        $release = Read-Release $releasePath
        Assert-OriginalHostedProject $release.revision
        Assert-Target -AllowMissingNamespace
        $cluster = Get-StartupObject namespace $Namespace
        $ca = $null
        $secrets = @{}
        if ($cluster) {
            $ca = Get-StartupObject configmap 'unitrack-hosted-db-ca'
            foreach ($name in 'users', 'equipment', 'loans') { $secrets[$name] = Get-StartupObject secret "unitrack-$name-db" }
            $secrets['internal-auth'] = Get-StartupObject secret 'unitrack-internal-auth'
        }
        if (-not $cluster -or -not $ca -or @($secrets.Values | Where-Object { -not $_ }).Count) {
            Confirm-StartupAction 'PROVISION minikube/unitrack-hosted'
            if (-not $ca) {
                $path = if ($options.Ca) { $options.Ca } else { Read-Host 'Full path to the approved prod-ca-2021.crt' }
                $cert = Get-Item -LiteralPath $path
                if ($cert.PSIsContainer -or -not $cert.Length -or $cert.Name -cne 'prod-ca-2021.crt') { throw 'Select the owner-approved CA certificate.' }
            }
            if (-not $cluster) {
                Invoke-Kube @('create', 'namespace', $Namespace) 'Create hosted namespace' | Out-Null
                $cluster = Get-StartupObject namespace $Namespace
            }
            if (-not $ca) {
                Invoke-Kube @('create', 'configmap', 'unitrack-hosted-db-ca', "--from-file=root.crt=$($cert.FullName)") 'Create hosted CA ConfigMap' | Out-Null
                $ca = Get-StartupObject configmap 'unitrack-hosted-db-ca'
            }
            foreach ($name in 'users', 'equipment', 'loans') {
                if ($secrets[$name]) { continue }
                $entry = Read-Host "Enter the raw $name runtime password from the approved handoff" -AsSecureString
                try {
                    if (-not $entry.Length) { throw "The $name runtime password is required." }
                    $encoded = [Uri]::EscapeDataString([Net.NetworkCredential]::new('', $entry).Password)
                    $port = if ($name -eq 'loans') { 5432 } else { 6543 }
                    $uri = "postgresql://unitrack_$($name)_runtime.$($HostedProjectRef):$encoded@$($HostedPoolerHost):$port/postgres?sslmode=verify-full"
                    New-StartupSecret "unitrack-$name-db" DATABASE_URL $uri
                } finally {
                    $entry.Dispose()
                    Remove-Variable encoded,uri -ErrorAction SilentlyContinue
                }
            }
            if (-not $secrets['internal-auth']) {
                $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
                $bytes = New-Object byte[] 32
                try { $rng.GetBytes($bytes); New-StartupSecret 'unitrack-internal-auth' INTERNAL_JWT_SECRET ([Convert]::ToBase64String($bytes)) }
                finally { [Array]::Clear($bytes, 0, $bytes.Length); $rng.Dispose() }
            }
        }
        Assert-Target
        Assert-HostedSecrets
        $loans = Get-StartupObject secret 'unitrack-loans-db'
        $binding = Get-LoansBinding $cluster $loans $ca
        if ($saved.binding -cne $binding) {
            Test-StartupLoans $loans $ca
            Assert-StartupBinding
            Save-StartupState 'loans-evidence' @{ binding = $binding }
        }
        $deployments = @{}
        foreach ($name in $names) { $deployments[$name] = Get-StartupObject deployment $name }
        $plan = Get-StartupPlan $deployments $release
        if ($plan.update) {
            Invoke-StartupRelease
            foreach ($name in $names) { $deployments[$name] = Get-StartupObject deployment $name }
            $verified = Get-StartupPlan $deployments $release
            if ($verified.update -or $verified.missing.Count) { throw 'Hosted Deployments do not match the updated release.' }
            Stop-StartupForward
        }
        $missing = $plan.missing
        if ($missing.Count) {
            $prepared = Find-StartupReport $release
            if (-not $prepared) {
                if ($missing.Count -ne 4) { throw 'Recover the matching prepared report before resuming the partial deployment.' }
                Invoke-StartupRelease -Bootstrap
                $prepared = Find-StartupReport $release
                if (-not $prepared) { throw 'No successfully prepared deployment report was produced.' }
            }
            $images = @{}
            foreach ($name in $names) { $images[$name] = $prepared.images.$name }
            Repair-StartupImages $images $release
            Assert-StartupBinding
            Write-Host 'Hosted Loans reconciles overdue equipment on startup and every minute. Confirm the coordinated rollout before authorizing workload deployment.'
            Confirm-StartupAction 'APPROVE WORKLOAD DEPLOYMENT minikube/unitrack-hosted'
            $HostedBootstrap = $true
            New-Item -ItemType Directory $renderRoot | Out-Null
            New-ReleaseOverlay $renderRoot $images
            Initialize-StartupDependencies (Join-Path $renderRoot 'dependencies.yaml')
        } else {
            $images = @{}
            foreach ($name in $names) { $images[$name] = (Get-App $deployments[$name]).image }
            Repair-StartupImages $images $release
        }
        foreach ($name in $names) {
            if ($missing -contains $name) {
                Assert-StartupBinding
                $file = Join-Path $renderRoot "$name.yaml"
                $candidate = Invoke-Kube @('create', '--dry-run=server', '--validate=strict', '-f', $file, '-o', 'json') "Validate hosted $name manifest" | ConvertFrom-Json
                if ($candidate.kind -cne 'Deployment' -or $candidate.metadata.name -cne $name -or $candidate.metadata.namespace -cne $Namespace -or
                    (Get-App $candidate).image -cne $prepared.images.$name) { throw "Unexpected prepared manifest for $name." }
                Invoke-Kube @('create', '--validate=strict', '-f', $file, '-o', 'name') "Create hosted $name" | Out-Null
            }
            $deployment = Get-Deployment $name
            $image = (Get-App $deployment).image
            $runtime = Get-RuntimeImage (Get-StartupImageReference $name $image)
            Assert-Rollout $name $deployment $image $runtime @{} | Out-Null
            Write-Host "$name Ready and healthy."
        }
        Start-StartupForward
        Write-Host 'UniTrack is ready at http://localhost:4301'
    }

    function Initialize-StartupDependencies($Path) {
        $manifests = (Get-Content -LiteralPath $Path -Raw) -split '(?m)^---\s*\r?\n'
        foreach ($manifest in $manifests) {
            if (-not $manifest.Trim()) { continue }
            $object = Invoke-Tool kubectl @('--context=minikube', "--namespace=$Namespace", 'create', '--dry-run=client', '--validate=strict', '-f', '-', '-o', 'name') 'Inspect generated dependency' 30 $manifest
            if ($object -cnotmatch '^(configmap/unitrack-(minikube-config|service-urls)-[a-z0-9]+|service/(users|equipment|loans|web))$') { throw 'Unexpected hosted dependency.' }
            $kind, $name = $object.Split('/')
            if (-not (Get-StartupObject $kind $name)) {
                Assert-StartupBinding
                Invoke-Tool kubectl @('--context=minikube', "--namespace=$Namespace", 'create', '--validate=strict', '-f', '-', '-o', 'name') "Create hosted $object" 30 $manifest | Out-Null
            }
        }
    }

    $mutex = New-Object Threading.Mutex($false, 'UniTrack-Hosted-Startup')
    $locked = $false
    # Keep the token available to metadata checks without passing it to Minikube or the port-forward.
    $script:startupGitHubToken = $env:UNITRACK_GITHUB_TOKEN
    try {
        $env:UNITRACK_GITHUB_TOKEN = $null
        try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
        if (-not $locked) { throw 'Another UniTrack launcher is running.' }
        if ($options.Stop) { Stop-StartupForward }
        elseif ($options.ForwardOnly) { Restore-StartupForward }
        else {
            try { Invoke-Startup }
            finally { if ($renderRoot) { Remove-StartupScratch $renderRoot } }
        }
    } finally {
        $env:UNITRACK_GITHUB_TOKEN = $script:startupGitHubToken
        Remove-Variable startupGitHubToken -Scope Script
        if ($locked) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
} $startupOptions

$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'start-unitrack.ps1'), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw 'Startup script has parser errors.' }
# Exercise the production decision functions without invoking the host or cluster.
$body = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.ScriptBlockExpressionAst] -and
        $node.ScriptBlock.ParamBlock.Parameters[0].Name.VariablePath.UserPath -eq 'options'
}, $true).ScriptBlock
$functions = $body.Extent.Text.Substring(1, $body.Extent.Text.LastIndexOf('    $mutex = ') - 1)
$module = Import-Module (Join-Path $PSScriptRoot 'MinikubeDeployment.psm1') -Force -PassThru
$priorLocal = $env:LOCALAPPDATA
if (-not $env:LOCALAPPDATA) { $env:LOCALAPPDATA = [IO.Path]::GetTempPath() }
try {
    & $module ([scriptblock]::Create($functions + [Environment]::NewLine + @'
function Assert-Equal($Actual, $Expected, $Label) {
    if ($Actual -cne $Expected) { throw "$Label expected '$Expected', got '$Actual'." }
}
function Deployment($Name) {
    [pscustomobject]@{ spec = [pscustomobject]@{ replicas = 1; template = [pscustomobject]@{ spec = [pscustomobject]@{
        containers = @([pscustomobject]@{ name = 'app'; imagePullPolicy = 'Never'; image = $fakeImages[$Name] })
    } } } }
}
function ObjectMetadata($Id, $Version = '1') {
    [pscustomobject]@{ metadata = [pscustomobject]@{ uid = $Id; resourceVersion = $Version } }
}
$realLoansProbe = (Get-Item Function:Test-StartupLoans).ScriptBlock
$realForwardStop = (Get-Item Function:Stop-StartupForward).ScriptBlock
function Get-Command { [pscustomobject]@{ Source = 'mock' } }
function minikube {
    $global:LASTEXITCODE = 0
    if ($args -contains 'start') {
        Assert-Equal ($args -contains '--keep-context') ($state.context -eq 'other') 'preserve existing context'
        $calls.Add('start:minikube')
        return
    }
    if ($state.stopped) { '{"Host":"Stopped","APIServer":"Stopped","Kubeconfig":"Stopped"}' }
    else { '{"Host":"Running","APIServer":"Running","Kubeconfig":"Configured"}' }
}
function Invoke-Tool($Tool, $Arguments, $Action) {
    switch ($Action) {
        'Verify local Docker context' { 'npipe://test' }
        'Check default Docker context' { 'desktop-linux' }
        'Read startup Kubernetes context' {
            Assert-Equal ($Arguments -join ' ') 'config view -o jsonpath={.current-context}' 'read unset context without error'
            $state.context
        }
        'Select the existing Minikube context' {
            Assert-Equal ($Arguments -join ' ') 'config use-context minikube' 'select Minikube'
            Assert-Equal $state.context '' 'replace only an unset context'
            $state.context = 'minikube'
            $calls.Add('context:minikube')
        }
        default { throw "Unexpected tool call: $Action" }
    }
}
function Invoke-Docker($Arguments, $Action) {
    if ($Action -ne 'Check Docker engine') { throw "Unexpected Docker call: $Action" }
    'linux/x86_64'
}
function Assert-StartupStorage { if ($state.unprotected) { throw 'Unprotected storage' }; $calls.Add('storage:verified') }
function Assert-OriginalHostedProject {}
function Assert-Target {
    param([switch]$AllowMissingNamespace)
    if ($state.context -cne 'minikube') { throw 'Expected the Minikube context.' }
}
function Assert-HostedSecrets {}
function Confirm-StartupAction($Phrase) { $calls.Add($Phrase) }
function Read-StartupState($Name) { if ($Name -eq 'loans-evidence') { $state.evidence } }
function Save-StartupState($Name, $Value) { $state.evidence = $Value }
function Read-Host {
    param($Prompt, [switch]$AsSecureString)
    if ($Prompt -eq 'Enter the approved Supabase publishable key') {
        Assert-Equal $AsSecureString.IsPresent $true 'hidden publishable key prompt'
        $calls.Add('input:public-key')
        return (ConvertTo-SecureString " sb_publishable_prompt_fixture`t" -AsPlainText -Force)
    }
    ConvertTo-SecureString 'synthetic fixture' -AsPlainText -Force
}
function Get-Item { [pscustomobject]@{ PSIsContainer = $false; Length = 100; Name = 'prod-ca-2021.crt'; FullName = 'fake-certificate' } }
function Get-StartupObject($Kind, $Name) {
    if ($Kind -eq 'namespace') { return $state.cluster }
    if ($Kind -eq 'configmap') { return $state.ca }
    if ($Kind -eq 'secret') { return $state.secrets[$Name] }
    if ($Kind -eq 'deployment') { return $state.deployments[$Name] }
    throw "Unexpected lookup $Kind/$Name"
}
function New-StartupSecret($Name, $Key, $Value) {
    $calls.Add("secret:$Name")
    $state.secrets[$Name] = ObjectMetadata $Name
}
function Test-StartupLoans { $calls.Add('loans:verify') }
function Find-StartupReport { if ($state.prepared) { @{ images = [pscustomobject]$fakeImages } } }
function Invoke-UniTrackDeployment {
    param($Environment, $HostedProjectRef, $HostedPoolerHost, $ConfirmHostedPrerequisites, $ReleasePath, $ReportRoot, $HostedBootstrap, [switch]$Apply)
    Assert-Equal $Environment 'Hosted' 'hosted release mode'
    Assert-Equal $ConfirmHostedPrerequisites $true 'hosted prerequisite gate'
    Assert-AuthConfiguration
    if ($calls.Contains('input:public-key')) {
        Assert-Equal $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY 'sb_publishable_prompt_fixture' 'prompted key reaches deployment'
    }
    if ($HostedBootstrap) {
        if ($Apply) { $calls.Add('prepare'); $state.prepared = $true } else { $calls.Add('dry-run') }
    } else {
        if (-not $Apply) {
            $calls.Add('update:dry-run')
            if ($state.failDryRun) { throw 'Rollout preflight failed.' }
            return
        }
        if (-not $calls.Contains('update:dry-run')) { throw 'Expected the update dry run first.' }
        $calls.Add('update:apply')
        if ($state.rejectUpdate) { throw 'Deployment authorization was not given.' }
        foreach ($name in $names) { $state.deployments[$name] = Deployment $name }
    }
}
function Repair-StartupImages { $calls.Add('images:verify') }
function New-ReleaseOverlay {}
function Initialize-StartupDependencies { $calls.Add('dependencies:create-missing') }
function Invoke-Kube($Arguments, $Action) {
    switch -Wildcard ($Action) {
        'Create hosted namespace' { $state.cluster = ObjectMetadata 'namespace'; $calls.Add('namespace:create'); break }
        'Create hosted CA*' { $state.ca = ObjectMetadata 'ca'; $calls.Add('ca:create'); break }
        'Validate hosted * manifest' {
            $name = ($Action -split ' ')[2]
            $candidate = Deployment $name
            $candidate | Add-Member kind 'Deployment'
            $candidate | Add-Member metadata @{ name = $name; namespace = $Namespace }
            $candidate | ConvertTo-Json -Depth 12 -Compress
        }
        'Create hosted *' {
            $name = ($Action -split ' ')[2]
            $state.deployments[$name] = Deployment $name
            $calls.Add("create:$name")
        }
        default { throw "Unexpected Kubernetes action: $Action" }
    }
}
function Get-Deployment($Name) { $state.deployments[$Name] }
function Get-RuntimeImage { @{ id = 'mock-image-id' } }
function Assert-Rollout($Name) { $calls.Add("health:$Name") }
function Start-StartupForward { $calls.Add('forward') }
function Stop-StartupForward { $calls.Add('forward:reset') }

$release = Read-Release $releasePath
$fakeImages = @{ web = "unitrack-web:hosted-auth-$($release.revision.Substring(0, 12))-$('a' * 32)" }
foreach ($name in 'users', 'equipment', 'loans') { $fakeImages[$name] = $release.images.$name }
$options = @{ Ca = 'fake-certificate' }
foreach ($scenario in 'fresh', 'configured', 'complete', 'partial', 'changed-binding', 'unprotected', 'update', 'update-rejected', 'update-dry-run-failed', 'old-partial', 'other-context') {
    $calls = New-Object 'Collections.Generic.List[string]'
    $state = @{ secrets = @{}; deployments = @{}; stopped = $false; context = 'minikube' }
    if ($scenario -in 'fresh', 'update') { $state.context = '' }
    if ($scenario -eq 'other-context') { $state.context = 'other'; $state.stopped = $true }
    if ($scenario -ne 'fresh') {
        $state.cluster = ObjectMetadata 'namespace'
        $state.ca = ObjectMetadata 'ca'
        foreach ($name in 'unitrack-users-db', 'unitrack-equipment-db', 'unitrack-loans-db', 'unitrack-internal-auth') {
            $state.secrets[$name] = ObjectMetadata $name
        }
    } else { $state.stopped = $true }
    if ($scenario -in 'complete', 'partial', 'changed-binding', 'update', 'update-rejected', 'update-dry-run-failed', 'old-partial') {
        $state.evidence = @{ binding = Get-LoansBinding $state.cluster $state.secrets['unitrack-loans-db'] $state.ca }
        $state.prepared = $true
        $existing = if ($scenario -in 'partial', 'old-partial') { @('users', 'equipment') } else { $names }
        foreach ($name in $existing) { $state.deployments[$name] = Deployment $name }
    }
    if ($scenario -in 'update', 'update-rejected', 'update-dry-run-failed', 'old-partial') {
        $state.deployments.users.spec.template.spec.containers[0].image = 'ghcr.io/jana-salman/unitrack-users@sha256:' + ('f' * 64)
    }
    if ($scenario -eq 'changed-binding') { $state.secrets['unitrack-loans-db'].metadata.resourceVersion = '2' }
    if ($scenario -eq 'unprotected') {
        $state.unprotected = $true
        try { Invoke-Startup; throw 'Expected storage failure' }
        catch { Assert-Equal $_.Exception.Message 'Unprotected storage' $scenario }
        Assert-Equal $calls.Count 0 $scenario
        continue
    }
    if ($scenario -eq 'other-context') {
        try { Invoke-Startup; throw 'Expected context guard' }
        catch { Assert-Equal $_.Exception.Message 'Expected the Minikube context.' $scenario }
        Assert-Equal $state.context 'other' $scenario
        Assert-Equal ($calls -contains 'start:minikube') $true $scenario
        continue
    }
    if ($scenario -eq 'old-partial') {
        try { Invoke-Startup; throw 'Expected partial release refusal' }
        catch { Assert-Equal $_.Exception.Message 'Finish or recover the existing partial release before updating it.' $scenario }
        Assert-Equal (@($calls | Where-Object { $_ -match '^(update:|create:|forward|prepare)' }).Count) 0 $scenario
        continue
    }
    if ($scenario -eq 'update-rejected') { $state.rejectUpdate = $true }
    if ($scenario -eq 'update-dry-run-failed') { $state.failDryRun = $true }
    $oldUrl = $env:NEXT_PUBLIC_SUPABASE_URL
    $oldKey = $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    $env:NEXT_PUBLIC_SUPABASE_URL = "https://$HostedProjectRef.supabase.co"
    $callerKey = if ($scenario -in 'configured', 'update') { '' } else { 'sb_publishable_caller_fixture' }
    $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $callerKey
    try {
        if ($scenario -eq 'update-dry-run-failed') {
            try { Invoke-Startup; throw 'Expected failed dry run' }
            catch { Assert-Equal $_.Exception.Message 'Rollout preflight failed.' $scenario }
            Assert-Equal ($calls -contains 'update:apply') $false $scenario
            Assert-Equal ($calls -contains 'forward:reset') $false $scenario
            continue
        }
        if ($scenario -eq 'update-rejected') {
            try { Invoke-Startup; throw 'Expected update approval refusal' }
            catch { Assert-Equal $_.Exception.Message 'Deployment authorization was not given.' $scenario }
            Assert-Equal ($calls -contains 'forward') $false $scenario
            Assert-Equal ($calls -contains 'forward:reset') $false $scenario
            continue
        }
        Invoke-Startup
        Assert-Equal ([string]$env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) $callerKey 'caller public configuration'
    }
    finally {
        $env:NEXT_PUBLIC_SUPABASE_URL = $oldUrl
        $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $oldKey
        if (Test-Path -LiteralPath $renderRoot) { [IO.Directory]::Delete($renderRoot) }
    }
    $expectedCreates = switch ($scenario) {
        { $_ -in 'fresh', 'configured' } { 'create:users,create:equipment,create:loans,create:web' }
        'partial' { 'create:loans,create:web' }
        default { '' }
    }
    Assert-Equal (($calls | Where-Object { $_ -like 'create:*' }) -join ',') $expectedCreates $scenario
    Assert-Equal (@($calls | Where-Object { $_ -like 'secret:*' }).Count) $(if ($scenario -eq 'fresh') { 4 } else { 0 }) $scenario
    Assert-Equal ($calls -contains 'prepare') ($scenario -in 'fresh', 'configured') $scenario
    Assert-Equal ($calls -contains 'CONFIRM HOSTED DATABASE PREREQUISITES') ($scenario -in 'fresh', 'configured', 'update') $scenario
    Assert-Equal ($calls -contains 'loans:verify') ($scenario -in 'fresh', 'configured', 'changed-binding') $scenario
    Assert-Equal ($calls -contains 'APPROVE WORKLOAD DEPLOYMENT minikube/unitrack-hosted') ($scenario -in 'fresh', 'configured', 'partial') $scenario
    Assert-Equal ($calls -contains 'start:minikube') ($scenario -eq 'fresh') $scenario
    Assert-Equal ($calls -contains 'context:minikube') ($scenario -in 'fresh', 'update') $scenario
    Assert-Equal ($calls -contains 'input:public-key') ($scenario -in 'configured', 'update') $scenario
    Assert-Equal ($calls -contains 'update:dry-run') ($scenario -eq 'update') $scenario
    Assert-Equal ($calls -contains 'update:apply') ($scenario -eq 'update') $scenario
    Assert-Equal ($calls -contains 'forward:reset') ($scenario -eq 'update') $scenario
    Assert-Equal $calls[$calls.Count - 1] 'forward' $scenario
}
Write-Host 'Startup tests passed: fresh, configured, complete, partial, changed Secrets, unprotected storage, approved update, denied update, failed dry run, and mismatched partial release.'

& {
    $calls = New-Object 'Collections.Generic.List[string]'
    function Invoke-Tool($Tool, $Arguments, $Action) {
        if ($Tool -ne 'git' -or $Action -ne 'Read reviewed Loans probe') { throw 'Unexpected probe tool call.' }
        'SELECT 1;'
    }
    function Invoke-Docker($Arguments, $Action, $Seconds, $InputText) {
        if ($Arguments[0] -eq 'image') { return 'fake-pinned-image' }
        Assert-Equal ($Arguments -contains '--pull=never') $true 'probe download guard'
        Assert-Equal ($Arguments -contains 'PGSSLMODE=verify-full') $true 'probe TLS'
        Assert-Equal ($Arguments -contains '5432') $true 'probe session port'
        Assert-Equal (($Arguments -join ' ') -match 'synthetic password') $false 'probe command arguments'
        Assert-Equal ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($InputText.Trim()))) 'synthetic password' 'probe stdin'
        $calls.Add('session')
        't|t|t'
    }
    $route = 'postgresql://test:synthetic%20password@pooler.invalid:5432/postgres?sslmode=verify-full'
    $secret = @{ data = @{ DATABASE_URL = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($route)) } }
    & $realLoansProbe $secret @{ data = @{ 'root.crt' = 'synthetic CA' } }
    Assert-Equal (@($calls | Where-Object { $_ -eq 'session' }).Count) 2 'independent Loans sessions'
}

& {
    $savedTime = [datetime]'2026-12-01T00:00:00Z'
    $calls = New-Object 'Collections.Generic.List[string]'
    function Read-StartupState { @{ id = 123; started = $savedTime.ToUniversalTime().ToString('o') } }
    function Get-StartupForward { @{ ProcessId = 123; CreationDate = $creationTime } }
    function Stop-Process { param($Id); $calls.Add("stop:$Id") }
    function Remove-Item { param($LiteralPath); $calls.Add('remove:state') }
    $creationTime = $savedTime.AddSeconds(1)
    & $realForwardStop
    Assert-Equal ($calls -join ',') 'remove:state' 'reused PID'
    $calls.Clear()
    $creationTime = $savedTime
    & $realForwardStop
    Assert-Equal ($calls -join ',') 'stop:123,remove:state' 'launcher owned PID'
}
Write-Host 'Startup tests passed: probe uses two private stdin sessions, and shutdown verifies process ownership.'
'@)) @{}
} finally {
    $env:LOCALAPPDATA = $priorLocal
    Remove-Module $module
}

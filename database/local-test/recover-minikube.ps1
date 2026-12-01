[CmdletBinding()]
param(
  [switch]$Repair,
  [string]$SyntheticProfiles,
  [ValidateRange(1,65535)][int]$LocalAuthPort = 54321
)

$ErrorActionPreference = 'Stop'
$project = 'unitrack-minikube-db-test'

function Invoke-Checked($Command, [string[]]$Arguments, $Step, [string]$InputText) {
  $ErrorActionPreference = 'Continue'
  $PSNativeCommandUseErrorActionPreference = $false
  if ($InputText) { $result = $InputText | & $Command @Arguments 2>$null }
  else { $result = & $Command @Arguments 2>$null }
  if ($LASTEXITCODE -ne 0) { throw "$Step failed (exit $LASTEXITCODE)." }
  $result
}

function Read-SyntheticProfiles {
  if (-not $SyntheticProfiles) { return '[]' }
  try { $entries = Get-Content -LiteralPath $SyntheticProfiles -Raw | ConvertFrom-Json }
  catch { throw 'Cannot read the synthetic profile mapping JSON.' }
  if ($entries -isnot [array] -or $entries.Count -ne 4) { throw 'Supply exactly one local synthetic identity for each role.' }
  $rows = foreach ($entry in $entries) {
    if ($entry.id -isnot [string] -or $entry.id -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $entry.email -isnot [string] -or $entry.email -cnotmatch '\Aunitrack-(?:local-)?test-[a-z0-9-]+@(?:mail\.aub\.edu|aub\.edu\.lb)\z' -or
        $entry.role -cnotin @('student','lab_assistant','professor','lab_manager') -or
        ($entry.PSObject.Properties['labId'] -and $entry.labId -cne 7001)) {
      throw 'Mapping entries require a local Auth UUID, a reserved unitrack-test or unitrack-local-test email, a supported role, and disposable lab 7001.'
    }
    @{ id = $entry.id; email = $entry.email; role = $entry.role }
  }
  foreach ($field in @('id','email','role')) {
    if (@($rows | ForEach-Object { $_[$field] } | Sort-Object -Unique).Count -ne 4) {
      throw "Synthetic profile mapping contains duplicate $field values."
    }
  }
  ConvertTo-Json -InputObject @($rows) -Compress
}

function New-PostgresVerifier([Security.SecureString]$Password) {
  $plaintext = [Net.NetworkCredential]::new('', $Password).Password
  if ($plaintext -cnotmatch '\A[\x20-\x7E]+\z') {
    throw 'Use the existing nonempty ASCII local database password.'
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes($plaintext)
  $plaintext = $null
  $salt = New-Object byte[] 16
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($salt) } finally { $random.Dispose() }
  $sha256 = [Security.Cryptography.HashAlgorithmName]::SHA256
  $derive = $null
  try {
    $derive = [Security.Cryptography.Rfc2898DeriveBytes]::new($bytes, $salt, 4096, $sha256)
    $key = $derive.GetBytes(32)
    $hmac = [Security.Cryptography.HMACSHA256]::new($key)
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
      $stored = $hash.ComputeHash($hmac.ComputeHash([Text.Encoding]::ASCII.GetBytes('Client Key')))
      $server = $hmac.ComputeHash([Text.Encoding]::ASCII.GetBytes('Server Key'))
      'SCRAM-SHA-256$4096:{0}${1}:{2}' -f [Convert]::ToBase64String($salt),
        [Convert]::ToBase64String($stored), [Convert]::ToBase64String($server)
    } finally {
      $hmac.Dispose()
      $hash.Dispose()
      [Array]::Clear($key, 0, $key.Length)
    }
  } finally {
    [Array]::Clear($bytes, 0, $bytes.Length)
    if ($derive) { $derive.Dispose() }
  }
}

function Get-DisposableDatabaseCredential([string]$DatabaseUrl, [string]$Service) {
  $uri = $null
  if (-not [Uri]::TryCreate($DatabaseUrl, [UriKind]::Absolute, [ref]$uri) -or
      $uri.Scheme -cnotin @('postgres','postgresql') -or $uri.Host -cne 'host.minikube.internal' -or
      $uri.Port -ne 55433 -or $uri.AbsolutePath -cne '/unitrack_test' -or $uri.Fragment -or
      ($uri.Query -and $uri.Query -cnotmatch '\A\?sslmode=(disable|prefer|require|verify-ca|verify-full)\z')) {
    throw "The DATABASE_URL for $Service must target the disposable Minikube PostgreSQL endpoint."
  }
  $parts = $uri.UserInfo -split ':', 2
  $login = [Uri]::UnescapeDataString($parts[0])
  if ($parts.Count -ne 2 -or $login -cnotin @("unitrack_${Service}_local","unitrack_${Service}_minikube_runtime") -or -not $parts[1]) {
    throw "The DATABASE_URL must contain an approved disposable login for $Service and its password."
  }
  [pscustomobject]@{
    Login = $login
    Password = ConvertTo-SecureString ([Uri]::UnescapeDataString($parts[1])) -AsPlainText -Force
  }
}

function Get-LocalServiceRepair([string]$Service, [string[]]$ExistingLogins) {
  $expectedSecret = "unitrack-$Service-db"
  $deployment = Invoke-Checked kubectl ($kube + @('get',"deployment/$Service",'-o','json')) "Read $Service database Secret reference" |
    ConvertFrom-Json
  $envEntry = @($deployment.spec.template.spec.containers |
    Where-Object { $_.name -ceq 'app' } |
    ForEach-Object { $_.env } |
    Where-Object { $_.name -ceq 'DATABASE_URL' })
  if ($envEntry.Count -ne 1 -or $envEntry[0].valueFrom.secretKeyRef.name -cne $expectedSecret -or
      $envEntry[0].valueFrom.secretKeyRef.key -cne 'DATABASE_URL') {
    throw "The $Service deployment must reference DATABASE_URL in its expected local Secret."
  }
  $credential = $null
  try {
    $encodedUrl = Invoke-Checked kubectl ($kube + @('get','secret',$expectedSecret,'-o','jsonpath={.data.DATABASE_URL}')) "Read approved local DATABASE_URL for $Service"
    try { $databaseUrl = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encodedUrl)) }
    catch { throw "Invalid DATABASE_URL encoding in the local $Service Secret." }
    $credential = Get-DisposableDatabaseCredential $databaseUrl $Service
    [pscustomobject]@{
      Login = $credential.Login
      Verifier = if ($credential.Login -cnotin $ExistingLogins) { New-PostgresVerifier $credential.Password }
    }
  } finally {
    $encodedUrl = $null
    $databaseUrl = $null
    if ($credential) { $credential.Password.Dispose() }
  }
}

function Invoke-RecoverySql([switch]$Inspect, [hashtable]$Verifiers) {
  $profileData = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($mapping))
  $verifierJson = ConvertTo-Json -InputObject $Verifiers -Compress
  $verifierData = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($verifierJson))
  $repairMode = if ($Repair) { 'true' } else { 'false' }
  $inspectMode = if ($Inspect) { 'true' } else { 'false' }
  $inputSql = @(
    "\set mapping $profileData"
    "\set verifiers $verifierData"
    "\set repair $repairMode"
    "\set inspect $inspectMode"
    (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'recover-minikube.sql') -Raw)
  ) -join [Environment]::NewLine
  $step = if ($Repair) { 'Repair disposable database. Check migrations, bootstrap TCP restriction, role membership and profile consistency' }
          else { 'Verify disposable database. Check migrations, role membership and profile consistency' }
  Invoke-Checked docker ($docker + @('exec','-i',$container,'psql','-X','-q','-A','-t','--single-transaction',
    '-v','ON_ERROR_STOP=1','-U','unitrack_local_test','-d','unitrack_test','-f','-')) $step $inputSql
}

foreach ($tool in @('docker','curl','kubectl','minikube')) {
  if (-not (Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue)) {
    throw "Required tool missing: $tool."
  }
}
$curlPath = (Get-Command curl -CommandType Application | Select-Object -First 1).Source
$mapping = Read-SyntheticProfiles
$context = Invoke-Checked docker @('context','show') 'Read Docker context'
$endpoint = Invoke-Checked docker @('context','inspect',$context,'--format','{{.Endpoints.docker.Host}}') 'Read Docker endpoint'
if ($endpoint -cnotmatch '^(npipe:////\./pipe/|unix:///)') { throw 'Select a local Docker context.' }

$docker = @('--context', $context)
$containers = @(Invoke-Checked docker ($docker + @('ps','-q','--filter',"label=com.docker.compose.project=$project",
  '--filter','label=com.docker.compose.service=postgres')) 'Check Docker and locate running disposable PostgreSQL')
if ($containers.Count -ne 1 -or $containers[0] -cnotmatch '^[a-f0-9]{12,64}$') {
  throw 'Expected one running disposable Minikube PostgreSQL container. Follow the harness instructions before recovery.'
}
$container = $containers[0]
$port = Invoke-Checked docker ($docker + @('port',$container,'5432/tcp')) 'Check disposable PostgreSQL port binding'
if ($port -cne '127.0.0.1:55433') { throw 'Expected the disposable PostgreSQL port bound to loopback on 55433.' }

$kube = @('--context=minikube','--namespace=unitrack','--request-timeout=55s')
if ((Invoke-Checked kubectl @('config','current-context') 'Read current Kubernetes context') -cne 'minikube') {
  throw 'Select the local minikube Kubernetes context.'
}
$nodeIds = Invoke-Checked kubectl ($kube + @('get','nodes','-o','json')) 'Read Kubernetes node identity' | ConvertFrom-Json
$machineId = Invoke-Checked minikube @('-p','minikube','ssh','--','cat /etc/machine-id') 'Read local Minikube node identity'
if ($nodeIds.items.Count -ne 1 -or $machineId -cnotmatch '^[a-f0-9]{32}$' -or
    $nodeIds.items[0].status.nodeInfo.machineID -cne $machineId) {
  throw 'Kubernetes does not match the local single-node minikube profile.'
}
$null = Invoke-Checked kubectl ($kube + @('get','namespace','unitrack','-o','name')) 'Check unitrack namespace'
$authStatus = Invoke-Checked $curlPath @('--disable','--silent','--max-time','5','--noproxy','*','--output',
  'NUL','--write-out','%{http_code}',"http://127.0.0.1:$LocalAuthPort/auth/v1/health") 'Check local Auth gateway'
if ($authStatus -notin @('200','401','403')) { throw 'The local Auth gateway did not return an expected health response.' }

$backendServices = @('users','equipment','loans')
$existing = @(Invoke-RecoverySql -Inspect -Verifiers @{})
if ($existing | Where-Object { $_ -cnotmatch '\Aunitrack_(users|equipment|loans)_(local|minikube_runtime)\z' }) {
  throw 'Unexpected login inventory from the disposable database.'
}
if (-not $Repair) {
  $missing = @($backendServices | Where-Object {
    "unitrack_${_}_local" -cnotin $existing -and "unitrack_${_}_minikube_runtime" -cnotin $existing
  })
  if ($missing.Count) {
    throw "Missing supported disposable runtime login for: $($missing -join ', '). Review the local Deployment before approving repair."
  }
}
$verifiers = @{}
try {
  if ($Repair) {
    foreach ($service in $backendServices) {
      $selected = Get-LocalServiceRepair $service $existing
      $verifiers[$selected.Login] = $selected.Verifier
    }
  }
  $null = Invoke-RecoverySql -Verifiers $verifiers
} finally {
  $verifiers.Clear()
}

if ($Repair) { Write-Host 'Disposable database recovery completed. Existing Kubernetes Secrets were preserved.' }
else { Write-Host 'Disposable database verified. Use -Repair to restore missing fixtures or logins.' }
$services = [ordered]@{ users = 3001; equipment = 3002; loans = 3003; web = 3000 }
foreach ($service in $services.Keys) {
  $null = Invoke-Checked kubectl ($kube + @('rollout','status',"deployment/$service",'--timeout=45s')) "Wait for $service readiness; check its local image and Secret references"
  $deployment = Invoke-Checked kubectl ($kube + @('get',"deployment/$service",'-o','json')) "Read $service Deployment" | ConvertFrom-Json
  $list = Invoke-Checked kubectl ($kube + @('get','pods','-l',"app.kubernetes.io/name=$service",'-o','json')) "Read $service Pods" | ConvertFrom-Json
  $pods = @($list.items | Where-Object { -not $_.metadata.deletionTimestamp })
  if ($deployment.spec.replicas -lt 1 -or $pods.Count -ne $deployment.spec.replicas -or
      $deployment.status.readyReplicas -ne $deployment.spec.replicas) {
    throw "Unexpected ready replica count for $service."
  }
  foreach ($pod in $pods) {
    if (-not ($pod.status.conditions | Where-Object { $_.type -eq 'Ready' -and $_.status -eq 'True' })) {
      throw "A $service Pod is not Ready."
    }
    $port = $services[$service]
    $probe = "fetch('http://127.0.0.1:$port/health',{redirect:'error',signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"
    $null = Invoke-Checked kubectl ($kube + @('exec',"pod/$($pod.metadata.name)",'-c','app','--','node','-e',$probe)) "Check $service Pod health"
  }
  Write-Host "$service Deployment ready and healthy."
}

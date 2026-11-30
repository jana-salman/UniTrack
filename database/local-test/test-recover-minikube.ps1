$ErrorActionPreference = 'Stop'
$errors = $null
$source = Join-Path $PSScriptRoot 'recover-minikube.ps1'
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$null, [ref]$errors)
if ($errors) { throw 'Recovery script has a PowerShell syntax error.' }
foreach ($name in 'Read-SyntheticProfiles','Get-DisposableDatabaseCredential','Get-LocalServiceRepair','New-PostgresVerifier') {
  $definition = $ast.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $name
  }, $true)
  . ([scriptblock]::Create($definition.Extent.Text))
}

function Assert-Throws([scriptblock]$Check, [string]$Expected) {
  try { $null = & $Check }
  catch {
    if ($_.Exception.Message -match $Expected -and $_.Exception.Message -notmatch 'postgresql://|synthetic-canary') { return }
    throw 'Unexpected or unsafe failure message.'
  }
  throw 'Unsafe input was accepted.'
}

$SyntheticProfiles = Join-Path ([IO.Path]::GetTempPath()) ('unitrack-profile-test-' + [guid]::NewGuid() + '.json')
try {
  foreach ($prefix in 'unitrack-test','unitrack-local-test') {
    $rows = foreach ($role in 'student','lab_assistant','professor','lab_manager') {
      @{ id = [guid]::NewGuid().ToString(); email = "$prefix-$($role.Replace('_','-'))@mail.aub.edu"; role = $role; labId = 7001 }
    }
    $rows | ConvertTo-Json | Set-Content -LiteralPath $SyntheticProfiles -Encoding ascii
    $actual = Read-SyntheticProfiles | ConvertFrom-Json
    if ($actual.Count -ne 4 -or @($actual | Where-Object { $_.email -cnotlike "$prefix-*" }).Count) {
      throw "Synthetic alias compatibility failed for $prefix."
    }
  }
  $rows[0].email = 'unitrack-local-test-student@example.test'
  $rows | ConvertTo-Json | Set-Content -LiteralPath $SyntheticProfiles -Encoding ascii
  Assert-Throws { Read-SyntheticProfiles } 'reserved'
} finally {
  Remove-Item -LiteralPath $SyntheticProfiles
}

$kube = @('--context=minikube','--namespace=unitrack')
$script:secretReads = 0
$script:secretKey = 'DATABASE_URL'
function Invoke-Checked($Command, $Arguments, $Step) {
  if ($Command -cne 'kubectl' -or $Arguments[0] -cne '--context=minikube' -or $Arguments[1] -cne '--namespace=unitrack') {
    throw 'Unscoped Kubernetes command.'
  }
  if ($Arguments -ccontains 'deployment/users') {
    return (@{spec=@{template=@{spec=@{containers=@(
      @{name='app';env=@(@{name='DATABASE_URL';valueFrom=@{secretKeyRef=@{name='unitrack-users-db';key=$script:secretKey}}})}
    )}}}} | ConvertTo-Json -Depth 15 -Compress)
  }
  if ($Arguments -ccontains 'secret' -and $Arguments -ccontains 'unitrack-users-db' -and
      $Arguments[-1] -ceq 'jsonpath={.data.DATABASE_URL}') {
    $script:secretReads++
    return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script:fixtureUrl))
  }
  throw 'Unexpected Kubernetes command.'
}

foreach ($suffix in 'local','minikube_runtime') {
  $login = "unitrack_users_$suffix"
  $script:fixtureUrl = "postgresql://${login}:synthetic-canary%3A%40@host.minikube.internal:55433/unitrack_test"
  $missing = Get-LocalServiceRepair 'users' @()
  if ($missing.Login -cne $login -or $missing.Verifier -cnotmatch '^SCRAM-SHA-256\$4096:') {
    throw "Missing login compatibility failed for $suffix."
  }
  $existing = Get-LocalServiceRepair 'users' @($login)
  if ($existing.Login -cne $login -or $existing.Verifier) {
    throw "Existing login would be recreated for $suffix."
  }
}
$script:secretKey = 'another-key'
Assert-Throws { Get-LocalServiceRepair 'users' @() } 'must reference DATABASE_URL'
if ($script:secretReads -ne 4) { throw 'Read a Secret after a mismatched Deployment reference.' }
foreach ($url in @(
  'postgresql://unitrack_users_local:synthetic-canary@remote.example.test:55433/unitrack_test',
  'postgresql://unitrack_loans_minikube_runtime:synthetic-canary@host.minikube.internal:55433/unitrack_test',
  'postgresql://unitrack_users_minikube_runtime:synthetic-canary@host.minikube.internal:55433/unitrack_test?host=remote.example.test'
)) {
  Assert-Throws { Get-DisposableDatabaseCredential $url 'users' } 'DATABASE_URL'
}

Write-Host 'PASS: both synthetic alias and login conventions, existing login preservation, scoped Secret reads, and unsafe target rejection.'

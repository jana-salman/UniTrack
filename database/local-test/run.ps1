[CmdletBinding()]
param(
  [switch]$KeepDatabase,
  [switch]$Minikube,
  [ValidateRange(1024, 65535)][int]$Port = 55433
)

$ErrorActionPreference = 'Stop'
$composeFile = Join-Path $PSScriptRoot 'compose.yaml'
$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$projectName = 'unitrack-sprint2-verification'
if ($Minikube) {
  $projectName = 'unitrack-minikube-db-test'
}
if ($Minikube -and $Port -ne 55433) { throw "Minikube verification requires port 55433." }
$databaseUrl = "postgresql://unitrack_local_test:local_test_only@127.0.0.1:$Port/unitrack_test"
$containerStarted = $false
$runSucceeded = $false
$previousComposeTestPort = $env:UNITRACK_LOCAL_TEST_PORT
$env:UNITRACK_LOCAL_TEST_PORT = [string]$Port

function Assert-LastExitCode([string]$step) {
  if ($LASTEXITCODE -ne 0) {
    throw "$step failed with exit code $LASTEXITCODE."
  }
}
function Invoke-PsqlFile([string]$path, [string]$step) {
  docker compose --project-name $projectName --file $composeFile exec -T postgres `
    psql -X --set ON_ERROR_STOP=1 --username unitrack_local_test `
    --dbname unitrack_test --file $path
  Assert-LastExitCode $step
}
try {
  if ($Minikube) {
    # Refuse to reuse or clean up a previously created integration database.
    $projectFilter = "label=com.docker.compose.project=$projectName"
    $existingContainers = docker ps --all --quiet --filter $projectFilter
    Assert-LastExitCode 'Check for existing Minikube test containers'
    $existingVolumes = docker volume ls --quiet --filter $projectFilter
    Assert-LastExitCode 'Check for existing Minikube test volumes'
    $existingNetworks = docker network ls --quiet --filter $projectFilter
    Assert-LastExitCode 'Check for existing Minikube test networks'
    if ($existingContainers -or $existingVolumes -or $existingNetworks) {
      throw 'The Minikube test project already exists. Inspect it before running the harness again.'
    }
  }
  Write-Host "Starting isolated disposable PostgreSQL on 127.0.0.1:$Port..."
  # Request cleanup before startup so a partial create/start failure cannot
  # leave this explicitly named local project behind.
  $containerStarted = $true
  docker compose --project-name $projectName --file $composeFile up --detach --wait postgres
  Assert-LastExitCode 'Docker PostgreSQL startup'

  Write-Host 'Running the existing read-only preflight against the synthetic baseline...'
  $preflight = docker compose --project-name $projectName --file $composeFile exec -T postgres `
    psql -X --set ON_ERROR_STOP=1 --tuples-only --no-align --field-separator '|' `
    --username unitrack_local_test --dbname unitrack_test `
    --file /workspace/database/verification/preflight_003_005.sql
  Assert-LastExitCode 'Read-only preflight'
  $preflight | ForEach-Object { Write-Host $_ }
  $preflightText = $preflight -join "`n"
  if ($preflightText -notmatch '(?m)^MIGRATION\|00_OVERALL_MIGRATION_GATE\|PASS\|' -or
      $preflightText -notmatch '(?m)^RUNTIME\|00_OVERALL_RUNTIME_GATE\|PASS\|') {
    throw 'The existing preflight did not return PASS for both overall gates.'
  }

  Write-Host 'Applying and verifying migration 003 locally...'
  Invoke-PsqlFile '/workspace/database/migrations/003_equipment_request_fingerprint.sql' 'Migration 003'
  Invoke-PsqlFile '/workspace/database/local-test/verify_003.sql' 'Migration 003 verification'

  Write-Host 'Applying and verifying migration 004 locally...'
  Invoke-PsqlFile '/workspace/database/migrations/004_loans_return_operation.sql' 'Migration 004'
  Invoke-PsqlFile '/workspace/database/local-test/verify_004.sql' 'Migration 004 verification'

  Write-Host 'Applying and verifying migration 005 locally...'
  Invoke-PsqlFile '/workspace/database/migrations/005_equipment_operation_guard.sql' 'Migration 005'
  Invoke-PsqlFile '/workspace/database/local-test/verify_005.sql' 'Migration 005 verification'

  Write-Host 'Applying and verifying migration 006 service isolation locally...'
  Invoke-PsqlFile '/workspace/database/migrations/006_service_database_isolation.sql' 'Migration 006'
  Invoke-PsqlFile '/workspace/database/local-test/verify_006.sql' 'Migration 006 verification'

  Write-Host 'Applying and verifying migration S2-02 locally...'
  Invoke-PsqlFile '/workspace/database/migrations/S2-02_no_double_booking.sql' 'Migration S2-02'
  Invoke-PsqlFile '/workspace/database/local-test/verify_S2-02.sql' 'Migration S2-02 verification'

  Write-Host 'Applying (twice, to prove idempotency) and verifying C430PRJCT-40 handover migration locally...'
  Invoke-PsqlFile '/workspace/database/migrations/C430PRJCT-40_S2-09_handover_confirmation.sql' 'Migration C430PRJCT-40'
  Invoke-PsqlFile '/workspace/database/migrations/C430PRJCT-40_S2-09_handover_confirmation.sql' 'Migration C430PRJCT-40 re-run'
  Invoke-PsqlFile '/workspace/database/local-test/verify_C430PRJCT-40.sql' 'Migration C430PRJCT-40 verification'
  Write-Host 'Re-verifying S2-02 after the handover migration (constraint must be untouched)...'
  Invoke-PsqlFile '/workspace/database/local-test/verify_S2-02.sql' 'Migration S2-02 re-verification'

  Write-Host 'Seeding a legacy returned loan before migration 007...'
  Invoke-PsqlFile '/workspace/database/local-test/prepare_007_legacy.sql' 'Migration 007 legacy fixture'

  Write-Host 'Applying migration 007 custody protection locally...'
  Invoke-PsqlFile '/workspace/database/migrations/007_custody_record_protection.sql' 'Migration 007 custody protection'

  Write-Host 'Verifying migration 007 custody protection locally...'
  Invoke-PsqlFile '/workspace/database/local-test/verify_007.sql' 'Migration 007 verification'
  Write-Host 'Re-verifying C430PRJCT-40 after final custody restrictions and before S2-01 adds its separate reservation grant...'
  Invoke-PsqlFile '/workspace/database/local-test/verify_C430PRJCT-40.sql' 'C430PRJCT-40 after migration 007 verification'

  Write-Host 'Applying S2-05 kit integrity and reservation resource migration locally...'
  Invoke-PsqlFile '/workspace/database/migrations/S2-05_kit_management.sql' 'Migration S2-05'
  Invoke-PsqlFile '/workspace/database/local-test/verify_S2-05.sql' 'Migration S2-05 verification'

  Write-Host 'Applying and verifying the staged S2-01 reservation permissions locally...'
  Invoke-PsqlFile '/workspace/database/migrations/S2-01_reservation_permissions.sql' 'Migration S2-01'
  Invoke-PsqlFile '/workspace/database/local-test/verify_S2-01.sql' 'Migration S2-01 verification'

  Write-Host 'Applying and verifying C3/C4 reservation status protection locally...'
  Invoke-PsqlFile '/workspace/database/migrations/S2-01_reservation_status_protection.sql' 'Reservation status protection migration'
  Invoke-PsqlFile '/workspace/database/local-test/verify_S2-01_status_protection.sql' 'Reservation status protection verification'
  # Run the hosted catalog/data probes against this disposable migrated fixture.
  $hostedSchema = docker compose --project-name $projectName --file $composeFile exec -T postgres `
    psql -X --set ON_ERROR_STOP=1 --tuples-only --no-align --field-separator '|' `
    --username unitrack_local_test --dbname unitrack_test `
    --file /workspace/database/verification/hosted-schema-read-only.sql
  Assert-LastExitCode 'Hosted catalog check on disposable schema'
  $signatureRows = @($hostedSchema -match '^(002|003|004|005|006|007|C430PRJCT-4[01]|S2-02|S2-05|S2-01 status)\|')
  if ($signatureRows.Count -eq 0 -or @($signatureRows -notmatch '\|t$').Count -or $hostedSchema -notcontains 't|t|t|t|t') {
    throw 'Hosted catalog check did not recognize the migrated disposable schema and final Loans grants.'
  }
  $hostedData = docker compose --project-name $projectName --file $composeFile exec -T postgres `
    psql -X --set ON_ERROR_STOP=1 --tuples-only --no-align --field-separator '|' `
    --username unitrack_local_test --dbname unitrack_test `
    --file /workspace/database/verification/hosted-data-preflight-read-only.sql
  Assert-LastExitCode 'Hosted data check on disposable fixtures'
  if ($hostedData -notcontains 'f|f|f|f') { throw 'Disposable fixtures unexpectedly tripped a hosted data conflict probe.' }
  Write-Host 'PASS: hosted catalog and data probes on the disposable migrated test database.'
  Push-Location $repositoryRoot
  try {
    Write-Host 'Building shared workspace packages used by the integration tests...'
    npm run build:packages
    Assert-LastExitCode 'Shared package build'

    Write-Host 'Running the existing static migration compatibility test...'
    npm test --workspace=@unitrack/equipment -- --run tests/migration-compatibility.test.ts
    Assert-LastExitCode 'Static migration compatibility test'

    $previousTestDatabaseUrl = $env:UNITRACK_TEST_DATABASE_URL
    $env:UNITRACK_TEST_DATABASE_URL = $databaseUrl
    try {
      Write-Host 'Running real PostgreSQL Equipment/Loans integration tests...'
      npm test --workspace=@unitrack/equipment -- --run tests/postgres-kits.integration.test.ts
      Assert-LastExitCode 'PostgreSQL kit integration test'

      npm test --workspace=@unitrack/loans -- --run tests/postgres-migrations.integration.test.ts
      Assert-LastExitCode 'PostgreSQL microservice integration test'

      npm test --workspace=@unitrack/loans -- --run tests/postgres-reservations.integration.test.ts
      Assert-LastExitCode 'PostgreSQL reservation integration test'

      npm test --workspace=@unitrack/loans -- --run tests/postgres-reservation-status-guard.integration.test.ts
      Assert-LastExitCode 'PostgreSQL reservation status guard integration test'
      Write-Host 'Running real PostgreSQL handover (C430PRJCT-40) integration tests as restricted service roles...'
      npm test --workspace=@unitrack/loans -- --run tests/postgres-overdue.integration.test.ts
      Assert-LastExitCode "PostgreSQL overdue integration tests"
      npm test --workspace=@unitrack/loans -- --run tests/postgres-handover.integration.test.ts
      Assert-LastExitCode 'PostgreSQL handover integration test'
    }
    finally {
      if ($null -eq $previousTestDatabaseUrl) {
        Remove-Item Env:UNITRACK_TEST_DATABASE_URL -ErrorAction SilentlyContinue
      }
      else {
        $env:UNITRACK_TEST_DATABASE_URL = $previousTestDatabaseUrl
      }
    }
  }
  finally {
    Pop-Location
  }

  Write-Host 'PASS: migrations 003-007, S2-01, S2-02, S2-05, S2-09 and S2-13 custody, plus reservation, kit, return, handover and C3/C4 status-guard integration checks, passed locally.'
  $runSucceeded = $true
}
finally {
  if ($containerStarted -and $KeepDatabase -and $runSucceeded) {
    Write-Host 'Keeping the disposable PostgreSQL container running for local browser acceptance.'
    Write-Host "After testing, run: docker compose --project-name $projectName --file .\database\local-test\compose.yaml down --volumes --remove-orphans"
  }
  elseif ($containerStarted) {
    Write-Host 'Removing the disposable PostgreSQL container and temporary data...'
    docker compose --project-name $projectName --file $composeFile down --volumes --remove-orphans
  }
  if ($null -eq $previousComposeTestPort) {
    Remove-Item Env:UNITRACK_LOCAL_TEST_PORT -ErrorAction SilentlyContinue
  }
  else {
    $env:UNITRACK_LOCAL_TEST_PORT = $previousComposeTestPort
  }
}

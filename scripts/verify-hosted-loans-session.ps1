[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^aws-[0-9]+-[a-z0-9-]+\.pooler\.supabase\.com$')]
    [string]$PoolerHost,

    [Parameter(Mandatory)]
    [string]$CaCertificatePath
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$probeRevision = 'f21ee04a3ebfcef8074aa01b8d564e4f9a66cf3f'
$guideRevision = '1035d14e069506b1368cb60e2a9ea635db3170e1'
$example = git -C $repo show ("${guideRevision}:apps/web/.env.example") 2>$null
if ($LASTEXITCODE -ne 0) { throw 'The pinned owner-guide revision must be available locally.' }
$origin = [regex]::Match(($example -join "`n"), '(?m)^NEXT_PUBLIC_SUPABASE_URL=https://([a-z0-9]{20})\.supabase\.co/?\s*$')
if (-not $origin.Success) { throw 'The approved Auth origin could not be resolved from the pinned revision.' }
$runtimeUser = "unitrack_loans_runtime.$($origin.Groups[1].Value)"

$ca = Get-Item -LiteralPath $CaCertificatePath
if ($ca.PSIsContainer -or $ca.Length -eq 0 -or $ca.FullName.Contains(',')) {
    throw 'Provide the approved dashboard CA as a nonempty certificate file.'
}
$probe = git -C $repo show ("${probeRevision}:database/verification/hosted-loans-session-read-only.sql") 2>$null
if ($LASTEXITCODE -ne 0 -or -not $probe) { throw 'The reviewed Loans probe revision must be available locally.' }

$context = docker context show
if ($LASTEXITCODE -ne 0 -or "$context".Trim() -cne 'desktop-linux') {
    throw 'Use the local Docker Desktop Linux context.'
}
$probeDirectory = Join-Path ([IO.Path]::GetTempPath()) ("unitrack-hosted-loans-" + [guid]::NewGuid())
$probeFile = Join-Path $probeDirectory 'hosted-loans-session-read-only.sql'
try {
    New-Item -ItemType Directory -Path $probeDirectory | Out-Null
    [IO.File]::WriteAllLines($probeFile, [string[]]$probe, [Text.Encoding]::ASCII)
    # psql reads the password without echoing it. Docker receives only public
    # connection metadata. No URI, password file, or password env is passed.
    docker --context desktop-linux run --rm --pull=never -it --entrypoint psql `
        --mount "type=bind,source=$probeFile,target=/probe.sql,readonly" `
        --mount "type=bind,source=$($ca.FullName),target=/root.crt,readonly" `
        --env 'PGSSLMODE=verify-full' --env 'PGSSLROOTCERT=/root.crt' --env 'PGCONNECT_TIMEOUT=10' `
        postgres:17 -X -W -v ON_ERROR_STOP=1 -h $PoolerHost -p 5432 -d postgres -U $runtimeUser -f /probe.sql
    if ($LASTEXITCODE -ne 0) { throw 'Docker psql did not complete the hosted Loans probe.' }
} finally {
    if (Test-Path -LiteralPath $probeFile) { Remove-Item -LiteralPath $probeFile }
    if (Test-Path -LiteralPath $probeDirectory) { Remove-Item -LiteralPath $probeDirectory }
}

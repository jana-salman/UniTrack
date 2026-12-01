function Assert-OriginalHostedProject($Revision) {
    $template = Invoke-Tool git @('show', "${Revision}:apps/web/.env.example") 'Read approved Web Auth template'
    $original = [regex]::Match($template, '(?m)^NEXT_PUBLIC_SUPABASE_URL=https://([a-z0-9]{20})\.supabase\.co/?\r?$')
    if (-not $original.Success -or $original.Groups[1].Value -cne $HostedProjectRef) {
        throw 'The hosted project does not match the approved Web Auth template.'
    }
}

function Assert-HostedAuthOrigin($Url, $ProjectRef, $PoolerHost) {
    if ($ProjectRef -cnotmatch '^[a-z0-9]{20}$' -or
        $PoolerHost -cnotmatch '^[a-z0-9-]+\.pooler\.supabase\.com$' -or
        $Url -cne "https://$ProjectRef.supabase.co/") {
        throw 'Use the approved hosted project ref, its HTTPS Auth origin, and its dashboard pooler hostname.'
    }
}

function Assert-HostedDatabaseUrl($Name, $Connection, $ProjectRef, $PoolerHost) {
    $uri = $null
    $port = if ($Name -eq 'loans') { 5432 } else { 6543 }
    if (-not [Uri]::TryCreate([string]$Connection, [UriKind]::Absolute, [ref]$uri) -or
        $uri.Scheme -notin @('postgres', 'postgresql') -or $uri.Host -cne $PoolerHost -or
        $uri.Port -ne $port -or $uri.AbsolutePath -cne '/postgres' -or
        $uri.Query -cne '?sslmode=verify-full' -or $uri.Fragment) {
        throw "Invalid hosted database route or TLS mode for $Name."
    }
    $user, $password = $uri.UserInfo -split ':', 2
    $identity = [Uri]::UnescapeDataString($user)
    # The Loans session evidence must cover the runtime login actually deployed.
    $allowedRole = if ($Name -eq 'loans') { 'runtime' } else { '(?:runtime|dev)' }
    if (-not $password -or $identity -cnotmatch ("^unitrack_${Name}_${allowedRole}\." + [regex]::Escape($ProjectRef) + '$')) {
        throw "Invalid restricted hosted database identity for $Name."
    }
}

function Assert-HostedSecrets {
    foreach ($name in @('users', 'equipment', 'loans')) {
        try {
            $secret = Invoke-Kube @('get', "secret/unitrack-$name-db", '-o', 'json') "Read hosted $name database configuration" | ConvertFrom-Json
            $connection = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($secret.data.DATABASE_URL))
        } catch {
            throw "Hosted database Secret is missing or invalid for $name."
        }
        Assert-HostedDatabaseUrl $name $connection $HostedProjectRef $HostedPoolerHost
    }
    try {
        $secret = Invoke-Kube @('get', 'secret/unitrack-internal-auth', '-o', 'json') 'Read hosted internal authentication configuration' | ConvertFrom-Json
        $bytes = [Convert]::FromBase64String($secret.data.INTERNAL_JWT_SECRET)
    } catch {
        throw 'Hosted internal authentication Secret is missing or invalid.'
    }
    if ($bytes.Length -lt 32) { throw 'Hosted internal authentication Secret must contain at least 32 bytes.' }
    $ca = Invoke-Kube @('get', 'configmap/unitrack-hosted-db-ca', '-o', 'json') 'Read hosted database CA configuration' | ConvertFrom-Json
    if ($ca.data.'root.crt' -notmatch '\A-----BEGIN CERTIFICATE-----\r?\n') {
        throw 'Install the approved Supabase CA certificate in the hosted database CA ConfigMap.'
    }
}

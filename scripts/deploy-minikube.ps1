[CmdletBinding()]
param(
    [switch]$Apply,
    [string]$ReleasePath,
    [string]$Namespace,
    [string]$DockerContext,
    [string]$ReportRoot,
    [ValidateRange(30, 600)][int]$RolloutSeconds
)

$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'MinikubeDeployment.psm1') -Force
Invoke-UniTrackDeployment @PSBoundParameters

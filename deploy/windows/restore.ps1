[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory)][string]$BackupId,
    [Parameter(Mandatory)][string]$TargetDataDir,
    [string]$Root = "$env:ProgramData\StageInventory",
    [string]$Node = 'node.exe'
)
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
$target = Get-StageRoot $TargetDataDir
$release = (Get-Content -LiteralPath (Join-Path $rootPath 'release.txt') -Raw).Trim()
if (Test-Path -LiteralPath $target) { throw 'Wähle einen neuen, noch nicht vorhandenen Datenpfad.' }
if (-not $PSCmdlet.ShouldProcess($target, 'Sicherung in separater, leerer PostgreSQL-Datenbank wiederherstellen')) { return }
$previousUrl = $env:STAGE_RESTORE_DATABASE_URL
$previousDir = $env:STAGE_RESTORE_DATA_DIR
try {
    if (-not $previousUrl) {
        $env:STAGE_RESTORE_DATABASE_URL = [Net.NetworkCredential]::new('', (Read-Host 'PostgreSQL-Verbindungs-URL der leeren Zieldatenbank' -AsSecureString)).Password
    }
    $env:STAGE_RESTORE_DATA_DIR = $target
    Invoke-StageBackupCommand $release $rootPath $Node @('restore', $BackupId, '--confirm')
} finally {
    $env:STAGE_RESTORE_DATABASE_URL = $previousUrl
    $env:STAGE_RESTORE_DATA_DIR = $previousDir
}

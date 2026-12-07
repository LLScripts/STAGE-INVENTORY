[CmdletBinding(SupportsShouldProcess)]
param([string]$Root = "$env:ProgramData\StageInventory", [string]$Node = 'node.exe', [string]$Verify)
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
$release = (Get-Content -LiteralPath (Join-Path $rootPath 'release.txt') -Raw).Trim()
$action = if ($Verify) { @('verify', $Verify) } else { @('create') }
if ($PSCmdlet.ShouldProcess($rootPath, 'Lokale Datensicherung ausführen')) {
    Invoke-StageBackupCommand $release $rootPath $Node $action
}

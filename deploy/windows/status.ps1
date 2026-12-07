[CmdletBinding()]
param([string]$Root = "$env:ProgramData\StageInventory", [ValidateRange(0, 1000)][int]$Tail = 0)
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
Get-Service -Name $StageServiceNames
if ($Tail -gt 0) {
    Get-ChildItem -LiteralPath (Join-Path $rootPath 'logs') -File -Filter '*.log' |
        ForEach-Object { Get-Content -LiteralPath $_.FullName -Tail $Tail }
}

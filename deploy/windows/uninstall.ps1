[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param([string]$Root = "$env:ProgramData\StageInventory")
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
foreach ($service in @($StageServiceNames[1], $StageServiceNames[0])) {
    if ((Get-Service -Name $service -ErrorAction SilentlyContinue) -and $PSCmdlet.ShouldProcess($service, 'Lokalen Windows-Dienst entfernen')) {
        Stop-Service -Name $service
        Invoke-StageNative (Join-Path $rootPath "$service.exe") @('uninstall')
    }
}

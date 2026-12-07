[CmdletBinding(SupportsShouldProcess, ConfirmImpact = 'High')]
param(
    [Parameter(Mandatory)][string]$ReleasePath,
    [string]$Root = "$env:ProgramData\StageInventory",
    [string]$Node = 'node.exe',
    [string]$Pnpm = 'pnpm.cmd',
    [ValidateRange(1024, 65535)][int]$Port = 3000
)
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
$release = Get-StageRoot $ReleasePath
$pointer = Join-Path $rootPath 'release.txt'
$old = (Get-Content -LiteralPath $pointer -Raw).Trim()
Assert-StageRelease $release
$nodePath = Get-StageRoot (Get-Command $Node -CommandType Application).Source
if ($release -eq $old) { throw 'Installiere neue Versionen in einem eigenen Release-Ordner.' }
if (-not $PSCmdlet.ShouldProcess($release, 'Dienste im Wartungsfenster sichern, migrieren und umschalten')) { return }
Stop-Service -Name $StageServiceNames[1]
Stop-Service -Name $StageServiceNames[0]
$backupId = $null
$migrationStarted = $false
try {
    $backupId = Invoke-StageBackupCommand $old $rootPath $nodePath @('create') | Select-Object -Last 1
    Invoke-StageBackupCommand $old $rootPath $nodePath @('verify', $backupId)
    $read = $StageServiceNames | ForEach-Object { "NT SERVICE\${_}:(OI)(CI)RX" }
    Invoke-StageNative icacls.exe (@($release, '/grant') + $read) | Out-Null
    $migrationStarted = $true
    Invoke-StageMigration $release $rootPath $Pnpm
    foreach ($service in $StageServiceNames) { Write-StageService $rootPath $release $nodePath $service }
    Start-Service -Name $StageServiceNames[0]
    Wait-StageReadiness $Port
    Start-Service -Name $StageServiceNames[1]
    Write-StageText $pointer $release
    Write-Output "Update aktiv. Sicherung $backupId."
} catch {
    if ($migrationStarted) {
        Stop-Service -Name $StageServiceNames -ErrorAction SilentlyContinue
        foreach ($service in $StageServiceNames) { Write-StageService $rootPath $old $nodePath $service }
        Write-Warning "Die Dienste bleiben gestoppt. Prüfe die Migration oder stelle Sicherung $backupId isoliert wieder her."
    } else {
        Start-Service -Name $StageServiceNames[0]
        Start-Service -Name $StageServiceNames[1]
    }
    throw
}

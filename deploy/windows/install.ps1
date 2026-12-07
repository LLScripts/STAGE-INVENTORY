[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][string]$ReleasePath,
    [Parameter(Mandatory)][string]$WinSWPath,
    [Parameter(Mandatory)][uri]$PublicBaseUrl,
    [Parameter(Mandatory)][string]$PostgresBin,
    [string]$Root = "$env:ProgramData\StageInventory",
    [string]$Node = 'node.exe',
    [string]$Pnpm = 'pnpm.cmd',
    [Security.SecureString]$DatabaseConnection,
    [ValidateRange(1024, 65535)][int]$Port = 3000
)
. "$PSScriptRoot/common.ps1"
$rootPath = Get-StageRoot $Root
$release = Get-StageRoot $ReleasePath
$postgres = Get-StageRoot $PostgresBin
if (-not $PublicBaseUrl.IsAbsoluteUri -or $PublicBaseUrl.Scheme -ne 'https' -or $PublicBaseUrl.AbsolutePath -ne '/' -or $PublicBaseUrl.Query -or $PublicBaseUrl.Fragment -or $PublicBaseUrl.UserInfo) {
    throw 'PublicBaseUrl muss eine HTTPS-Adresse ohne Pfad oder Anmeldedaten sein.'
}
Assert-StageRelease $release
if (-not (Test-Path -LiteralPath (Join-Path $postgres 'pg_dump.exe'))) { throw 'PostgresBin muss pg_dump.exe enthalten.' }
if ((Get-FileHash -LiteralPath $WinSWPath -Algorithm SHA256).Hash -ne $StageWrapperHash) { throw 'Der WinSW-2.12.0-Binärdatei fehlt die erwartete Prüfsumme.' }
$nodePath = Get-StageRoot (Get-Command $Node -CommandType Application).Source
if ((& $nodePath --version) -notmatch '^v24\.') { throw 'Node.js 24 LTS ist erforderlich.' }
if (-not $PSCmdlet.ShouldProcess($rootPath, 'STAGE INVENTORY installieren und lokale Dienste starten')) { return }

New-Item -Path $rootPath -ItemType Directory -Force | Out-Null
Set-StageAcl $rootPath
foreach ($directory in @('data', 'backups', 'logs')) { New-Item -Path (Join-Path $rootPath $directory) -ItemType Directory -Force | Out-Null }
$envFile = Join-Path $rootPath 'settings.env'
if (-not (Test-Path -LiteralPath $envFile)) {
    if (-not $DatabaseConnection) { $DatabaseConnection = Read-Host 'PostgreSQL-Verbindungs-URL für die leere Anwendungsdatenbank' -AsSecureString }
    $database = [Net.NetworkCredential]::new('', $DatabaseConnection).Password
    if ($database -notmatch '^postgres(?:ql)?://[^\s"''#]+$') { throw 'Gib eine PostgreSQL-URL mit URL-kodierten Zugangsdaten ein.' }
    $settings = @"
NODE_ENV=production
LISTEN_HOST=127.0.0.1
TRUST_PROXY_ADDRESSES=127.0.0.1,::1
PORT=$Port
STAGE_WORKER_EXTERNAL=true
DATABASE_URL="$database"
PUBLIC_BASE_URL=$($PublicBaseUrl.GetLeftPart([UriPartial]::Authority))
SESSION_SECRET=$(New-StageSecret)
ENCRYPTION_KEY=$(New-StageSecret)
BACKUP_KEY=$(New-StageSecret)
SETUP_TOKEN=$(New-StageSecret)
DATA_DIR="$(Join-Path $rootPath 'data')"
BACKUP_DIR="$(Join-Path $rootPath 'backups')"
PG_BIN="$postgres"
"@
    Write-StageText $envFile $settings
}
foreach ($service in $StageServiceNames) {
    $exe = Join-Path $rootPath "$service.exe"
    if (-not (Get-Service -Name $service -ErrorAction SilentlyContinue)) {
        Copy-Item -LiteralPath $WinSWPath -Destination $exe
        Write-StageService $rootPath $release $nodePath $service
        Invoke-StageNative $exe @('install')
        Invoke-StageNative sc.exe @('sidtype', $service, 'unrestricted')
        Invoke-StageNative sc.exe @('config', $service, 'obj=', "NT SERVICE\$service")
    }
}
$read = $StageServiceNames | ForEach-Object { "NT SERVICE\${_}:(OI)(CI)RX" }
$modify = $StageServiceNames | ForEach-Object { "NT SERVICE\${_}:(OI)(CI)M" }
Set-StageAcl $rootPath $read
foreach ($directory in @('data', 'backups', 'logs')) { Set-StageAcl (Join-Path $rootPath $directory) $modify }
Invoke-StageNative icacls.exe (@($release, '/grant') + $read) | Out-Null
Invoke-StageMigration $release $rootPath $Pnpm
Write-StageText (Join-Path $rootPath 'release.txt') $release
Start-Service -Name $StageServiceNames[0]
Wait-StageReadiness $Port
Start-Service -Name $StageServiceNames[1]
Write-Output "Dienste gestartet. Einrichtungstoken im geschützten Ordner $rootPath."

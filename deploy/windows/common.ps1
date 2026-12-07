$ErrorActionPreference = 'Stop'
$StageServiceNames = @('StageInventoryApi', 'StageInventoryWorker')
$StageWrapperHash = '05B82D46AD331CC16BDC00DE5C6332C1EF818DF8CEEFCD49C726553209B3A0DA'

function Invoke-StageNative {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Fehler beim Aufruf von $([IO.Path]::GetFileName($Executable)) (Exitcode $LASTEXITCODE)." }
}

function Get-StageRoot {
    param([string]$Path)
    $result = [IO.Path]::GetFullPath($Path)
    if ($result -match '["%\r\n]' -or $result -eq [IO.Path]::GetPathRoot($result) -or $result.StartsWith('\\')) {
        throw 'Wähle einen lokalen Ordner ohne Anführungszeichen oder Prozentzeichen.'
    }
    return $result.TrimEnd('\')
}

function Assert-StageRelease {
    param([string]$Path)
    foreach ($relative in @('apps/server/dist/main.js', 'apps/server/dist/worker-main.js', 'apps/server/dist/backup-cli.js',
        'apps/web/dist/index.html', 'packages/database/prisma/schema.prisma', 'node_modules/.pnpm')) {
        if (-not (Test-Path -LiteralPath (Join-Path $Path $relative))) { throw "Im Release-Pfad fehlt $relative." }
    }
}

function Write-StageText {
    param([string]$Path, [string]$Content)
    [IO.File]::WriteAllText($Path, $Content, [Text.UTF8Encoding]::new($false))
}

function Set-StageAcl {
    param([string]$Path, [string[]]$Grants = @())
    $arguments = @($Path, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F') + $Grants
    Invoke-StageNative icacls.exe $arguments | Out-Null
}

function New-StageSecret {
    $bytes = [byte[]]::new(32)
    $random = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $random.GetBytes($bytes) } finally { $random.Dispose() }
    return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function Write-StageService {
    param([string]$Root, [string]$Release, [string]$Node, [string]$Name)
    $script = if ($Name -eq 'StageInventoryApi') { 'main.js' } else { 'worker-main.js' }
    $entry = [Security.SecurityElement]::Escape((Join-Path $Release "apps/server/dist/$script"))
    $bin = [Security.SecurityElement]::Escape($Node)
    $cwd = [Security.SecurityElement]::Escape($Release)
    $envFile = [Security.SecurityElement]::Escape((Join-Path $Root 'settings.env'))
    $logs = [Security.SecurityElement]::Escape((Join-Path $Root 'logs'))
    $xml = @"
<service>
  <id>$Name</id>
  <name>$Name</name>
  <description>STAGE INVENTORY v0.1.0</description>
  <executable>$bin</executable>
  <arguments>"$entry"</arguments>
  <workingdirectory>$cwd</workingdirectory>
  <env name="STAGE_ENV_FILE" value="$envFile" />
  <logpath>$logs</logpath>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>8</keepFiles></log>
  <startmode>Automatic</startmode>
  <delayedAutoStart>true</delayedAutoStart>
  <stoptimeout>45 sec</stoptimeout>
  <onfailure action="restart" delay="10 sec" />
</service>
"@
    Write-StageText (Join-Path $Root "$Name.xml") $xml
}

function Invoke-StageMigration {
    param([string]$Release, [string]$Root, [string]$Pnpm)
    $previous = $env:STAGE_ENV_FILE
    $env:STAGE_ENV_FILE = Join-Path $Root 'settings.env'
    Push-Location $Release
    try { Invoke-StageNative $Pnpm @('--filter', '@stage/database', 'exec', 'prisma', 'migrate', 'deploy') }
    finally { Pop-Location; $env:STAGE_ENV_FILE = $previous }
}

function Invoke-StageBackupCommand {
    param([string]$Release, [string]$Root, [string]$Node, [string[]]$Operation)
    $previous = $env:STAGE_ENV_FILE
    $env:STAGE_ENV_FILE = Join-Path $Root 'settings.env'
    try { Invoke-StageNative $Node (@((Join-Path $Release 'apps/server/dist/backup-cli.js')) + $Operation) }
    finally { $env:STAGE_ENV_FILE = $previous }
}

function Wait-StageReadiness {
    param([int]$Port)
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/v1/health/ready" -TimeoutSec 2
            if ($health.status -eq 'ok') { return }
        } catch { Start-Sleep -Seconds 1 }
    }
    throw 'Die API meldet keine Betriebsbereitschaft. Prüfe die lokalen Dienstprotokolle.'
}

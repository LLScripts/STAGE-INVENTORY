param([string]$Dotnet = 'dotnet.exe', [string]$MakeNsis = 'makensis.exe', [string]$SignTool)
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $files = Join-Path $PSScriptRoot 'release'
    $binary = Join-Path $files 'publish/StagePrintAgent.exe'
    $installer = Join-Path $files 'StagePrintAgent-Setup.exe'
    & $Dotnet publish StagePrintAgent.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=none -o (Join-Path $files 'publish')
    if ($LASTEXITCODE -ne 0) { throw 'Print Agent build failed.' }
    if ($SignTool) {
        & $SignTool sign /sha1 $env:STAGE_SIGNING_THUMBPRINT /fd SHA256 /tr $env:STAGE_TIMESTAMP_URL /td SHA256 $binary
        if ($LASTEXITCODE -ne 0) { throw 'Print Agent signature failed.' }
    }
    & $MakeNsis "/DSTAGE_BINARY=$binary" "/DSTAGE_OUTPUT=$installer" installer.nsi
    if ($LASTEXITCODE -ne 0) { throw 'Print Agent installer build failed.' }
    if ($SignTool) {
        & $SignTool sign /sha1 $env:STAGE_SIGNING_THUMBPRINT /fd SHA256 /tr $env:STAGE_TIMESTAMP_URL /td SHA256 $installer
        if ($LASTEXITCODE -ne 0) { throw 'Print Agent installer signature failed.' }
    }
} finally { Pop-Location }

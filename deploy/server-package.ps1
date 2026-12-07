param([string]$Output = 'release/StageInventory-Server.zip')
$ErrorActionPreference = 'Stop'
$repository = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$target = if ([IO.Path]::IsPathRooted($Output)) { [IO.Path]::GetFullPath($Output) }
    else { [IO.Path]::GetFullPath((Join-Path $repository $Output)) }
$staging = Join-Path ([IO.Path]::GetTempPath()) "stage-server-$([guid]::NewGuid().ToString('N'))"
New-Item $staging -ItemType Directory | Out-Null
try {
    $files = git -C $repository -c core.quotepath=false ls-files --cached --others --exclude-standard
    if ($LASTEXITCODE -ne 0) { throw 'Dateiliste konnte nicht gelesen werden.' }
    foreach ($file in $files | Select-Object -Unique) {
        if ($file -notmatch '^(apps/(server|web)/|packages/|deploy/|docs/|[^/]+\.(md|json|yaml|yml|mjs|ts)$|\.env\.example$|\.node-version$|\.npmrc$|\.dockerignore$|Dockerfile$)') { continue }
        $source = Join-Path $repository $file
        $destination = Join-Path $staging $file
        New-Item (Split-Path $destination -Parent) -ItemType Directory -Force | Out-Null
        Copy-Item -LiteralPath $source -Destination $destination
    }
    foreach ($folder in @('apps/server/dist', 'apps/web/dist', 'packages/barcode/dist', 'packages/database/dist', 'packages/shared/dist')) {
        $destination = Join-Path $staging $folder
        New-Item (Split-Path $destination -Parent) -ItemType Directory -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $repository $folder) -Destination $destination -Recurse
    }
    New-Item (Split-Path $target -Parent) -ItemType Directory -Force | Out-Null
    if (Test-Path -LiteralPath $target) { throw 'Die Zieldatei existiert bereits.' }
    tar.exe -a -cf $target -C $staging .
    if ($LASTEXITCODE -ne 0) { throw 'Server-ZIP konnte nicht erstellt werden.' }
    Write-Output $target
} finally {
    $resolved = (Resolve-Path -LiteralPath $staging).Path
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if ($resolved.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase) -and (Split-Path $resolved -Leaf) -match '^stage-server-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}

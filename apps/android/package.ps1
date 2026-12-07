$ErrorActionPreference = 'Stop'
if (-not $env:ANDROID_HOME) { throw 'Setze ANDROID_HOME auf das installierte Android SDK.' }
Push-Location $PSScriptRoot
try {
    pnpm.cmd exec cap sync android
    if ($LASTEXITCODE -ne 0) { throw 'Capacitor-Synchronisierung fehlgeschlagen.' }
    Push-Location android
    try {
        .\gradlew.bat assembleDebug testDebugUnitTest --no-daemon --console=plain
        if ($LASTEXITCODE -ne 0) { throw 'Android-Build oder Unit-Tests fehlgeschlagen.' }
    } finally { Pop-Location }
    New-Item release -ItemType Directory -Force | Out-Null
    Copy-Item android/app/build/outputs/apk/debug/app-debug.apk release/StageInventory-Android-debug.apk
} finally { Pop-Location }

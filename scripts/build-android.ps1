<#
.SYNOPSIS
  Builds the signed Özgürce İzle Android TV APK.

.DESCRIPTION
  `tauri android build` links the Rust library into the Android project with a
  symbolic link, which Windows refuses unless Developer Mode is on. This script
  lets Tauri compile the library, copies it into jniLibs itself and then runs
  Gradle with the Rust tasks skipped. With Developer Mode on, plain
  `npx tauri android build --apk` works as well.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1
  powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1 -Targets aarch64,armv7,x86_64
#>
param(
  [string[]]$Targets = @('aarch64', 'armv7', 'i686', 'x86_64')
)

# Accept both `-Targets a,b` and `-Targets "a,b"` (the latter is what `-File` passes).
$Targets = @($Targets | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })

# Native tools write progress to stderr; in Windows PowerShell that must not abort the script.
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$root = Split-Path $PSScriptRoot -Parent
$android = Join-Path $root 'src-tauri\gen\android'

$abi = @{ aarch64 = 'arm64-v8a'; armv7 = 'armeabi-v7a'; i686 = 'x86'; x86_64 = 'x86_64' }
$triple = @{ aarch64 = 'aarch64-linux-android'; armv7 = 'armv7-linux-androideabi'; i686 = 'i686-linux-android'; x86_64 = 'x86_64-linux-android' }
$arch = @{ aarch64 = 'arm64'; armv7 = 'arm'; i686 = 'x86'; x86_64 = 'x86_64' }

if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
if (-not $env:NDK_HOME) {
  $ndk = Get-ChildItem (Join-Path $env:ANDROID_HOME 'ndk') -Directory | Sort-Object Name -Descending | Select-Object -First 1
  if (-not $ndk) { throw 'Android NDK bulunamadı (Android Studio > SDK Manager > NDK).' }
  $env:NDK_HOME = $ndk.FullName
}
if (-not $env:JAVA_HOME -or -not (Test-Path (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
  $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
}
Write-Host "NDK:  $env:NDK_HOME"
Write-Host "Java: $env:JAVA_HOME"

Push-Location $root
try {
  foreach ($t in $Targets) {
    Write-Host "`n== Rust kütüphanesi: $t" -ForegroundColor Cyan
    # Compiles the frontend + Rust library; the trailing symlink step may fail on Windows.
    & npx.cmd tauri android build --apk --target $t --ci 2>&1 | ForEach-Object { "$_" } | Out-Host
    $so = Join-Path $root "src-tauri\target\$($triple[$t])\release\libozgurceizle_lib.so"
    if (-not (Test-Path $so)) { throw "Derlenmiş kütüphane yok: $so" }
    $dest = Join-Path $android "app\src\main\jniLibs\$($abi[$t])"
    New-Item -ItemType Directory -Force $dest | Out-Null
    $link = Join-Path $dest 'libozgurceizle_lib.so'
    if (Test-Path $link) { Remove-Item $link -Force }
    Copy-Item $so $link -Force
  }

  Write-Host "`n== Gradle: APK" -ForegroundColor Cyan
  $abiList = ($Targets | ForEach-Object { $abi[$_] }) -join ','
  $archList = ($Targets | ForEach-Object { $arch[$_] }) -join ','
  $targetList = $Targets -join ','
  $skip = @('-x', 'rustBuildUniversalRelease') + ($Targets | ForEach-Object { '-x'; "rustBuild$((Get-Culture).TextInfo.ToTitleCase($arch[$_]))Release" })
  Push-Location $android
  try {
    & .\gradlew.bat assembleUniversalRelease "-PabiList=$abiList" "-ParchList=$archList" "-PtargetList=$targetList" @skip --console=plain 2>&1 | ForEach-Object { "$_" } | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Gradle başarısız ($LASTEXITCODE)" }
  } finally { Pop-Location }

  $apk = Get-ChildItem (Join-Path $android 'app\build\outputs\apk\universal\release') -Filter *.apk | Select-Object -First 1
  $outDir = Join-Path $root 'release'
  New-Item -ItemType Directory -Force $outDir | Out-Null
  $out = Join-Path $outDir 'Ozgurceizle-AndroidTV.apk'
  Copy-Item $apk.FullName $out -Force
  Write-Host "`nAPK hazır: $out" -ForegroundColor Green
} finally {
  Pop-Location
}

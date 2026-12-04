[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$ReleaseDir,
    [string]$Version,
    [string]$UnsignedApk,
    [string]$CredentialFile = $env:PASSEPEE_SIGNING_FILE,
    [string]$BuildTools,
    [switch]$CheckConfigurationOnly,
    [switch]$VerifyOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = Join-Path $PSScriptRoot '../..' }
$RepoRoot = [IO.Path]::GetFullPath($RepoRoot)
if (-not $Version) { $Version = (Get-Content -LiteralPath (Join-Path $RepoRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version }
if ($Version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw 'Version must be major.minor.patch.' }
$parts = $Version.Split('.') | ForEach-Object { [long]$_ }
$versionCode = $parts[0] * 1000000L + $parts[1] * 1000L + $parts[2]
if ($parts[1] -ge 1000 -or $parts[2] -ge 1000 -or $versionCode -le 0 -or $versionCode -gt 2100000000L) { throw 'Version cannot be represented by the Android versionCode formula.' }
if (-not $ReleaseDir) { $ReleaseDir = Join-Path $RepoRoot "artifacts/releases/$Version" }
$ReleaseDir = [IO.Path]::GetFullPath($ReleaseDir)
$packageName = 'com.pc.pmsdev'
$expectedCertificate = 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68'
$expectedAbis = @('arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64')
$keyStore = Join-Path $RepoRoot 'release.keystore'
$signedApk = Join-Path $ReleaseDir "PassEPEE_密码管理_${Version}_安卓.apk"
$reportPath = Join-Path $ReleaseDir 'apk-verification.json'
if (-not $CredentialFile) { $CredentialFile = 'C:\WorkSpace\Android\安卓keystore.md' }

if (-not $UnsignedApk) {
    $UnsignedApk = Join-Path $RepoRoot 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
}
$UnsignedApk = [IO.Path]::GetFullPath($UnsignedApk)
if (-not $BuildTools) {
    $sdkRoot = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
    $BuildTools = Join-Path $sdkRoot 'build-tools/36.0.0'
}
$signerJar = Join-Path $BuildTools 'lib/apksigner.jar'
$aapt = Join-Path $BuildTools 'aapt2.exe'
$java = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java.exe' } else { (Get-Command java -ErrorAction Stop).Source }

function Get-PrivateSigningPasswords {
    param([string]$Path)
    # Parse only explicitly labelled fields; never print the private file or its values.
    $storePattern = '(?i)^\s*(?:[-*]\s*)?(?:PASSEPEE_RELEASE_STORE_PASS|storePassword|keystorePassword|[^:：=]*(?:keystore|密钥库)[^:：=]*(?:密码|口令)[^:：=]*)\s*[:：=]\s*(\S.*)$'
    $keyPattern = '(?i)^\s*(?:[-*]\s*)?(?:PASSEPEE_RELEASE_KEY_PASS|keyPassword|密钥密码|密钥口令|key[ -]?(?:password|passphrase|密码|口令))\s*[:：=]\s*(\S.*)$'
    $storeValues = @()
    $keyValues = @()
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        $storeMatch = [regex]::Match($line, $storePattern)
        $keyMatch = [regex]::Match($line, $keyPattern)
        if ($storeMatch.Success) { $storeValues += $storeMatch.Groups[1].Value.Trim() }
        if ($keyMatch.Success) { $keyValues += $keyMatch.Groups[1].Value.Trim() }
    }
    if ($storeValues.Count -ne 1 -or $keyValues.Count -gt 1) {
        throw 'Private signing configuration must contain one store password field and at most one key password field.'
    }
    # The existing private configuration records one shared keystore/key password.
    $keyPassword = if ($keyValues.Count -eq 1) { $keyValues[0] } else { $storeValues[0] }
    return @{ StorePassword = $storeValues[0]; KeyPassword = $keyPassword }
}

function Invoke-CheckedTool {
    param([string]$Executable, [string[]]$Arguments, [string]$FailureMessage)
    $toolOutput = & $Executable @Arguments 2>&1
    if ($LASTEXITCODE -ne 0) {
        # Fixed messages deliberately avoid echoing signing-tool diagnostics or private data.
        throw ($FailureMessage + ' (exit code ' + $LASTEXITCODE + ')')
    }
    return ($toolOutput -join [Environment]::NewLine)
}

function Get-ApkMetadata {
    param([string]$Path)
    $badging = Invoke-CheckedTool $aapt @('dump', 'badging', $Path) 'Could not read APK metadata'
    $package = [regex]::Match($badging, "package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'")
    if (-not $package.Success -or $package.Groups[1].Value -ne $packageName -or
        $package.Groups[2].Value -ne [string]$versionCode -or $package.Groups[3].Value -ne $Version) {
        throw "APK package or version differs from release $Version."
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $abis = @($archive.Entries | ForEach-Object {
            if ($_.FullName -match '^lib/([^/]+)/libapp_lib\.so$') { $Matches[1] }
        } | Sort-Object -Unique)
    } finally { $archive.Dispose() }
    if (@(Compare-Object $expectedAbis $abis).Count -ne 0) {
        throw 'APK must contain the application library for all four release ABIs.'
    }
    return @{ Package = $package.Groups[1].Value; VersionCode = [int]$package.Groups[2].Value;
        VersionName = $package.Groups[3].Value; Abis = $abis }
}

function Get-VerifiedApkReport {
    param([string]$Path)
    $signature = Invoke-CheckedTool $java @('-jar', $signerJar, 'verify', '--verbose', '--print-certs', $Path) 'APK signature verification failed'
    $certificate = [regex]::Match($signature, 'Signer #1 certificate SHA-256 digest:\s*([a-fA-F0-9]{64})')
    if (-not $certificate.Success -or $certificate.Groups[1].Value.ToLowerInvariant() -ne $expectedCertificate) {
        throw 'APK certificate differs from the established release certificate.'
    }
    if ($signature -match 'Signer #2 certificate SHA-256 digest:') { throw 'Unexpected additional APK signer.' }
    $metadata = Get-ApkMetadata $Path
    return [ordered]@{
        package = $metadata.Package
        versionCode = $metadata.VersionCode
        versionName = $metadata.VersionName
        abis = $metadata.Abis
        signatureVerified = $true
        certificateSha256 = $certificate.Groups[1].Value.ToLowerInvariant()
        sha256 = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
        bytes = (Get-Item -LiteralPath $Path).Length
        fileName = [IO.Path]::GetFileName($signedApk)
    }
}

if ($VerifyOnly -and $CheckConfigurationOnly) { throw 'VerifyOnly and CheckConfigurationOnly cannot be combined.' }
foreach ($requiredPath in @($signerJar, $aapt, $java)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw ('Required signing file or tool is missing: ' + $requiredPath) }
}
if ($VerifyOnly) {
    # Read-only resume/upload validation: no keystore, private file, or credentials needed.
    Get-VerifiedApkReport $signedApk | ConvertTo-Json -Depth 4
    return
}
if (-not (Test-Path -LiteralPath $keyStore -PathType Leaf)) { throw ('Required keystore is missing: ' + $keyStore) }
if ($env:PASSEPEE_RELEASE_STORE_PASS) {
    $passwords = @{
        StorePassword = $env:PASSEPEE_RELEASE_STORE_PASS
        KeyPassword = $(if ($env:PASSEPEE_RELEASE_KEY_PASS) { $env:PASSEPEE_RELEASE_KEY_PASS } else { $env:PASSEPEE_RELEASE_STORE_PASS })
    }
    $credentialSource = 'environment'
} else {
    if (-not (Test-Path -LiteralPath $CredentialFile -PathType Leaf)) { throw ('Required signing configuration is missing: ' + $CredentialFile) }
    $passwords = Get-PrivateSigningPasswords $CredentialFile
    if ($env:PASSEPEE_RELEASE_KEY_PASS) { $passwords.KeyPassword = $env:PASSEPEE_RELEASE_KEY_PASS }
    $credentialSource = 'private-file'
}
if ($CheckConfigurationOnly) {
    [pscustomobject]@{ configurationParsed = $true; credentialSource = $credentialSource; toolsPresent = $true;
        keyAlias = 'pmsapp'; versionName = $Version; versionCode = $versionCode }
    $passwords.Clear()
    return
}
if (-not (Test-Path -LiteralPath $UnsignedApk -PathType Leaf)) { throw 'The unsigned APK has not been built yet.' }
if ([string]::Equals($UnsignedApk, $signedApk, [StringComparison]::OrdinalIgnoreCase)) { throw 'Signed and unsigned APK paths must differ.' }
$null = Get-ApkMetadata $UnsignedApk
New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
$temporaryApk = Join-Path $ReleaseDir ('.android-sign-' + [guid]::NewGuid().ToString('N') + '.apk')

$oldStorePassword = [Environment]::GetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', 'Process')
$oldKeyPassword = [Environment]::GetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', 'Process')
try {
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', $passwords.StorePassword, 'Process')
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', $passwords.KeyPassword, 'Process')
    $passwords.Clear()
    $null = Invoke-CheckedTool $java @('-jar', $signerJar, 'sign', '--ks', $keyStore, '--ks-key-alias', 'pmsapp',
        '--ks-pass', 'env:PASSEPEE_RELEASE_STORE_PASS', '--key-pass', 'env:PASSEPEE_RELEASE_KEY_PASS',
        '--v4-signing-enabled', 'false', '--out', $temporaryApk, $UnsignedApk) 'Android release signing failed'
    $report = Get-VerifiedApkReport $temporaryApk
    # Publish only the fully verified candidate, retaining the previous APK on failure.
    if (Test-Path -LiteralPath $signedApk) { [IO.File]::Replace($temporaryApk, $signedApk, $null) }
    else { [IO.File]::Move($temporaryApk, $signedApk) }
    $json = $report | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($reportPath, $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    Write-Output $json
} finally {
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', $oldStorePassword, 'Process')
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', $oldKeyPassword, 'Process')
    $passwords.Clear()
    if (Test-Path -LiteralPath $temporaryApk -PathType Leaf) {
        Remove-Item -LiteralPath $temporaryApk -Force
    }
}

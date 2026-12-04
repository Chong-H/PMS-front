[CmdletBinding()]
param(
    [string]$UnsignedApk,
    [string]$CredentialFile = 'C:\WorkSpace\Android\安卓keystore.md',
    [string]$BuildTools,
    [switch]$CheckConfigurationOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$releaseVersion = '2.4.1'
$versionCode = 2004001
$packageName = 'com.pc.pmsdev'
$expectedCertificate = 'ba986121802b1519fb01624041cc35c0138feede23892432f84875cbabe36e68'
$expectedAbis = @('arm64-v8a', 'armeabi-v7a', 'x86', 'x86_64')
$keyStore = Join-Path $repoRoot 'release.keystore'
$signedApk = Join-Path $PSScriptRoot "PassEPEE_密码管理_${releaseVersion}_安卓.apk"
$reportPath = Join-Path $PSScriptRoot 'apk-verification.json'

if (-not $UnsignedApk) {
    $UnsignedApk = Join-Path $repoRoot 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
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
        $package.Groups[2].Value -ne [string]$versionCode -or $package.Groups[3].Value -ne $releaseVersion) {
        throw 'APK package or version differs from the expected 2.4.1 release.'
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

foreach ($requiredPath in @($CredentialFile, $keyStore, $signerJar, $aapt, $java)) {
    if (-not (Test-Path -LiteralPath $requiredPath -PathType Leaf)) { throw ('Required signing file or tool is missing: ' + $requiredPath) }
}
$passwords = Get-PrivateSigningPasswords $CredentialFile
if ($CheckConfigurationOnly) {
    [pscustomobject]@{ configurationParsed = $true; toolsPresent = $true; keyAlias = 'pmsapp'; versionName = $releaseVersion }
    $passwords.Clear()
    return
}
if (-not (Test-Path -LiteralPath $UnsignedApk -PathType Leaf)) { throw 'The unsigned APK has not been built yet.' }
if ([string]::Equals($UnsignedApk, $signedApk, [StringComparison]::OrdinalIgnoreCase)) { throw 'Signed and unsigned APK paths must differ.' }
if (Test-Path -LiteralPath $signedApk) { throw 'The signed release APK already exists. This script will not overwrite it.' }
$null = Get-ApkMetadata $UnsignedApk

$oldStorePassword = [Environment]::GetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', 'Process')
$oldKeyPassword = [Environment]::GetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', 'Process')
$completed = $false
try {
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', $passwords.StorePassword, 'Process')
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', $passwords.KeyPassword, 'Process')
    $passwords.Clear()
    $null = Invoke-CheckedTool $java @('-jar', $signerJar, 'sign', '--ks', $keyStore, '--ks-key-alias', 'pmsapp',
        '--ks-pass', 'env:PASSEPEE_RELEASE_STORE_PASS', '--key-pass', 'env:PASSEPEE_RELEASE_KEY_PASS',
        '--v4-signing-enabled', 'false', '--out', $signedApk, $UnsignedApk) 'Android release signing failed'
    $signature = Invoke-CheckedTool $java @('-jar', $signerJar, 'verify', '--verbose', '--print-certs', $signedApk) 'APK signature verification failed'
    $certificate = [regex]::Match($signature, 'Signer #1 certificate SHA-256 digest:\s*([a-fA-F0-9]{64})')
    if (-not $certificate.Success -or $certificate.Groups[1].Value.ToLowerInvariant() -ne $expectedCertificate) {
        throw 'APK certificate differs from the established release certificate.'
    }
    if ($signature -match 'Signer #2 certificate SHA-256 digest:') { throw 'Unexpected additional APK signer.' }
    $metadata = Get-ApkMetadata $signedApk
    $apkFile = Get-Item -LiteralPath $signedApk
    $report = [ordered]@{
        package = $metadata.Package
        versionCode = $metadata.VersionCode
        versionName = $metadata.VersionName
        abis = $metadata.Abis
        signatureVerified = $true
        certificateSha256 = $certificate.Groups[1].Value.ToLowerInvariant()
        sha256 = (Get-FileHash -LiteralPath $signedApk -Algorithm SHA256).Hash.ToLowerInvariant()
        bytes = $apkFile.Length
        fileName = $apkFile.Name
    }
    $json = $report | ConvertTo-Json -Depth 4
    [IO.File]::WriteAllText($reportPath, $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    $completed = $true
    Write-Output $json
} finally {
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_STORE_PASS', $oldStorePassword, 'Process')
    [Environment]::SetEnvironmentVariable('PASSEPEE_RELEASE_KEY_PASS', $oldKeyPassword, 'Process')
    $passwords.Clear()
    if (-not $completed -and (Test-Path -LiteralPath $signedApk -PathType Leaf)) {
        Remove-Item -LiteralPath $signedApk -Force
    }
}

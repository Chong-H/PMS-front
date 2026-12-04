[CmdletBinding()]
param(
    [string]$RepoRoot,
    [string]$ReleaseDir,
    [string]$Version,
    [switch]$VerifyOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $RepoRoot) { $RepoRoot = Join-Path $PSScriptRoot '../..' }
$RepoRoot = [IO.Path]::GetFullPath($RepoRoot)
if (-not $Version) { $Version = (Get-Content -LiteralPath (Join-Path $RepoRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version }
if ($Version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') { throw 'Version must be major.minor.patch.' }
if (-not $ReleaseDir) { $ReleaseDir = Join-Path $RepoRoot "artifacts/releases/$Version" }
$ReleaseDir = [IO.Path]::GetFullPath($ReleaseDir)
$exeName = "PassEPEE_${Version}_x64-setup.exe"
$msiName = "PassEPEE_${Version}_x64_en-US.msi"
$binary = Join-Path $RepoRoot 'src-tauri/target/release/PassEPEE.exe'
if ($VerifyOnly) {
    $exe = Join-Path $ReleaseDir $exeName
    $msi = Join-Path $ReleaseDir $msiName
} else {
    $exe = Join-Path $RepoRoot "src-tauri/target/release/bundle/nsis/$exeName"
    $msi = Join-Path $RepoRoot "src-tauri/target/release/bundle/msi/$msiName"
}
foreach ($file in @($exe, $msi)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -eq 0) {
        throw "Missing Windows artifact: $file"
    }
}
$versionPattern = '^' + [regex]::Escape($Version) + '(?:\.0)?$'
$installerVersion = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
if ($installerVersion -notmatch $versionPattern) { throw "Unexpected NSIS installer version: $installerVersion" }
$binaryVersion = $null
if (-not $VerifyOnly) {
    if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) { throw "Missing Windows binary: $binary" }
    $binaryVersion = (Get-Item -LiteralPath $binary).VersionInfo.ProductVersion
    if ($binaryVersion -notmatch $versionPattern) { throw "Unexpected binary version: $binaryVersion" }
}

function Get-MsiProperty {
    param($Database, [string]$Property)
    $view = $Database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = '$Property'")
    $record = $null
    try {
        [void]$view.Execute()
        $record = $view.Fetch()
        if (-not $record) { throw "Missing MSI property: $Property" }
        return ([string]$record.StringData(1)).Trim()
    } finally {
        [void]$view.Close()
        if ($record) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($record) }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($view)
    }
}

$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $null
try {
    $database = $installer.OpenDatabase($msi, 0)
    $msiVersion = Get-MsiProperty $database 'ProductVersion'
    $upgradeCode = Get-MsiProperty $database 'UpgradeCode'
} finally {
    if ($database) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($database) }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($installer)
}
if ($msiVersion -ne $Version) { throw "Unexpected MSI version: $msiVersion" }
if ($upgradeCode.Trim('{}').ToLowerInvariant() -ne '36d13464-c298-5e70-b585-6d86a7de2c5f') { throw 'MSI upgrade identity changed.' }
$artifacts = @(
    foreach ($source in @($exe, $msi)) {
        $file = Get-Item -LiteralPath $source
        $signature = (Get-AuthenticodeSignature -LiteralPath $source).Status.ToString()
        if ($signature -notin @('NotSigned', 'Valid')) { throw "Invalid Windows signature status: $signature" }
        [ordered]@{ name = $file.Name; bytes = $file.Length; authenticodeStatus = $signature;
            sha256 = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() }
    }
)
$report = [ordered]@{ productVersion = $Version; binaryProductVersion = $binaryVersion;
    installerProductVersion = $installerVersion; msiProductVersion = $msiVersion; msiUpgradeCode = $upgradeCode; artifacts = $artifacts }
$json = $report | ConvertTo-Json -Depth 5
if (-not $VerifyOnly) {
    New-Item -ItemType Directory -Path $ReleaseDir -Force | Out-Null
    Copy-Item -LiteralPath $exe -Destination (Join-Path $ReleaseDir $exeName) -Force
    Copy-Item -LiteralPath $msi -Destination (Join-Path $ReleaseDir $msiName) -Force
    [IO.File]::WriteAllText((Join-Path $ReleaseDir 'windows-verification.json'), $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
}
Write-Output $json

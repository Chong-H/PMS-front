$ErrorActionPreference = 'Stop'
$releaseVersion = '2.4.0'
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$bundleRoot = Join-Path $repoRoot 'src-tauri/target/release/bundle'
$binaryPath = Join-Path $repoRoot 'src-tauri/target/release/PassEPEE.exe'
$exeName = "PassEPEE_${releaseVersion}_x64-setup.exe"
$msiName = "PassEPEE_${releaseVersion}_x64_en-US.msi"
$exeSource = Join-Path $bundleRoot "nsis/$exeName"
$msiSource = Join-Path $bundleRoot "msi/$msiName"
foreach ($artifact in @($binaryPath, $exeSource, $msiSource)) {
    if (-not (Test-Path -LiteralPath $artifact -PathType Leaf)) { throw "Missing Windows artifact: $artifact" }
}
$binaryVersion = (Get-Item -LiteralPath $binaryPath).VersionInfo.ProductVersion
if ($binaryVersion -notmatch '^2\.4\.0(?:\.0)?$') { throw "Unexpected application version: $binaryVersion" }
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($msiSource, 0)
function Get-MsiProperty([string]$property) {
    $view = $database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = '$property'")
    [void]$view.Execute()
    $record = $view.Fetch()
    if (-not $record) { throw "Missing MSI property: $property" }
    $value = $record.StringData(1)
    [void]$view.Close()
    return ([string]$value).Trim()
}
$msiVersion = Get-MsiProperty 'ProductVersion'
$upgradeCode = Get-MsiProperty 'UpgradeCode'
if ($msiVersion -ne $releaseVersion) { throw "Unexpected MSI version: $msiVersion" }
if ($upgradeCode.Trim('{}').ToLowerInvariant() -ne '36d13464-c298-5e70-b585-6d86a7de2c5f') { throw 'MSI upgrade identity changed' }
$exeSignature = (Get-AuthenticodeSignature -LiteralPath $exeSource).Status.ToString()
$msiSignature = (Get-AuthenticodeSignature -LiteralPath $msiSource).Status.ToString()
if ($exeSignature -ne 'NotSigned' -or $msiSignature -ne 'NotSigned') { throw 'Unexpected Windows signature state; review before publishing' }
Copy-Item -LiteralPath $exeSource -Destination (Join-Path $PSScriptRoot $exeName)
Copy-Item -LiteralPath $msiSource -Destination (Join-Path $PSScriptRoot $msiName)
$report = [ordered]@{
    productVersion = $releaseVersion
    applicationBinaryVersion = $binaryVersion
    msiProductVersion = $msiVersion
    msiUpgradeCode = $upgradeCode
    authenticodeSigned = $false
    exeAuthenticodeStatus = $exeSignature
    msiAuthenticodeStatus = $msiSignature
    artifacts = @(
        foreach ($name in @($exeName, $msiName)) {
            $file = Get-Item -LiteralPath (Join-Path $PSScriptRoot $name)
            [ordered]@{ name = $name; bytes = $file.Length; sha256 = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
        }
    )
}
$json = $report | ConvertTo-Json -Depth 6
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot 'windows-verification.json'), $json, [System.Text.UTF8Encoding]::new($false))
$json

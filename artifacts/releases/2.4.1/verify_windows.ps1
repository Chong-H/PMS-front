$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$releaseVersion = (Get-Content -LiteralPath (Join-Path $repoRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json).version
if ($releaseVersion -ne '2.4.1') { throw 'This release script is for 2.4.1' }
$binary = Join-Path $repoRoot 'src-tauri/target/release/PassEPEE.exe'
$exeName = "PassEPEE_${releaseVersion}_x64-setup.exe"
$msiName = "PassEPEE_${releaseVersion}_x64_en-US.msi"
$exe = Join-Path $repoRoot "src-tauri/target/release/bundle/nsis/$exeName"
$msi = Join-Path $repoRoot "src-tauri/target/release/bundle/msi/$msiName"
foreach ($file in @($binary, $exe, $msi)) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or (Get-Item -LiteralPath $file).Length -eq 0) { throw "Missing Windows artifact: $file" }
}
$binaryVersion = (Get-Item -LiteralPath $binary).VersionInfo.ProductVersion
if ($binaryVersion -notmatch ('^' + [regex]::Escape($releaseVersion) + '(?:\.0)?$')) { throw "Unexpected binary version: $binaryVersion" }
$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $installer.OpenDatabase($msi, 0)
function Get-MsiProperty([string]$property) {
    $view = $database.OpenView("SELECT ``Value`` FROM ``Property`` WHERE ``Property`` = '$property'")
    [void]$view.Execute()
    $record = $view.Fetch()
    if (-not $record) { throw "Missing MSI property: $property" }
    $result = ([string]$record.StringData(1)).Trim()
    [void]$view.Close()
    return $result
}
$msiVersion = Get-MsiProperty 'ProductVersion'
$upgradeCode = Get-MsiProperty 'UpgradeCode'
if ($msiVersion -ne $releaseVersion) { throw "Unexpected MSI version: $msiVersion" }
if ($upgradeCode.Trim('{}').ToLowerInvariant() -ne '36d13464-c298-5e70-b585-6d86a7de2c5f') { throw 'MSI upgrade identity changed' }
$artifacts = @(
    foreach ($source in @($exe, $msi)) {
        $file = Get-Item -LiteralPath $source
        $signature = (Get-AuthenticodeSignature -LiteralPath $source).Status.ToString()
        Copy-Item -LiteralPath $source -Destination (Join-Path $PSScriptRoot $file.Name) -Force
        [ordered]@{ name = $file.Name; bytes = $file.Length; authenticodeStatus = $signature }
    }
)
$report = [ordered]@{ productVersion = $releaseVersion; binaryProductVersion = $binaryVersion; msiProductVersion = $msiVersion; msiUpgradeCode = $upgradeCode; artifacts = $artifacts }
$json = $report | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'windows-verification.json'), $json, [Text.UTF8Encoding]::new($false))
$json

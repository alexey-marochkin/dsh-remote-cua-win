[CmdletBinding()]
param(
    [string]$OutDir = '',
    [switch]$CreateZip
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $PSScriptRoot 'dist'
}

$fxDir = Join-Path ($env:WINDIR) 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $fxDir 'csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
    throw "NET Framework 4.8 compiler not found: $csc"
}

$wpfDir = Join-Path $fxDir 'WPF'
$helperSrc = Join-Path $PSScriptRoot 'src\RemoteCuaHelper.cs'
$hostSrc = Join-Path $PSScriptRoot 'src\RemoteCuaSessionHost.cs'

foreach ($srcFile in @($helperSrc, $hostSrc)) {
    if (-not (Test-Path -LiteralPath $srcFile)) {
        throw "C# source file not found: $srcFile"
    }
}

$helperDir = Join-Path $OutDir 'helper'
$daemonDir = Join-Path $OutDir 'daemon'
[void][IO.Directory]::CreateDirectory($OutDir)
[void][IO.Directory]::CreateDirectory($helperDir)
[void][IO.Directory]::CreateDirectory($daemonDir)

$helperExe = Join-Path $helperDir 'remote-cua-helper.exe'
$hostExe = Join-Path $daemonDir 'remote-cua-host.exe'

Write-Host 'Compiling remote-cua-helper.exe...'
& $csc /nologo /target:exe /optimize+ /platform:x64 `
    /r:"$(Join-Path $wpfDir 'UIAutomationClient.dll')" `
    /r:"$(Join-Path $wpfDir 'UIAutomationTypes.dll')" `
    /r:"$(Join-Path $wpfDir 'WindowsBase.dll')" `
    /r:System.Drawing.dll `
    /r:System.Windows.Forms.dll `
    /r:System.Web.Extensions.dll `
    /out:"$helperExe" `
    "$helperSrc"
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile RemoteCuaHelper.cs (exit code $LASTEXITCODE)"
}

Write-Host 'Compiling remote-cua-host.exe...'
& $csc /nologo /target:winexe /optimize+ /platform:x64 `
    /r:System.Web.Extensions.dll `
    /out:"$hostExe" `
    "$hostSrc"
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile RemoteCuaSessionHost.cs (exit code $LASTEXITCODE)"
}

$sumLines = New-Object System.Collections.Generic.List[string]
$helperHash = (Get-FileHash -LiteralPath $helperExe -Algorithm SHA256).Hash.ToLowerInvariant()
$hostHash = (Get-FileHash -LiteralPath $hostExe -Algorithm SHA256).Hash.ToLowerInvariant()
$sumLines.Add("$helperHash  helper/remote-cua-helper.exe")
$sumLines.Add("$hostHash  daemon/remote-cua-host.exe")

$zipPath = $null
if ($CreateZip) {
    $zipPath = Join-Path $OutDir 'remote-cua-host-binaries-win-x64.zip'
    if (Test-Path -LiteralPath $zipPath) {
        Remove-Item -LiteralPath $zipPath -Force
    }
    $stageDir = Join-Path $OutDir '_zip_stage'
    if (Test-Path -LiteralPath $stageDir) {
        Remove-Item -LiteralPath $stageDir -Recurse -Force
    }
    [void][IO.Directory]::CreateDirectory((Join-Path $stageDir 'helper'))
    [void][IO.Directory]::CreateDirectory((Join-Path $stageDir 'daemon'))
    Copy-Item -LiteralPath $helperExe -Destination (Join-Path $stageDir 'helper\remote-cua-helper.exe') -Force
    Copy-Item -LiteralPath $hostExe -Destination (Join-Path $stageDir 'daemon\remote-cua-host.exe') -Force
    Compress-Archive -Path (Join-Path $stageDir '*') -DestinationPath $zipPath -CompressionLevel Optimal -Force
    Remove-Item -LiteralPath $stageDir -Recurse -Force

    $zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $sumLines.Add("$zipHash  remote-cua-host-binaries-win-x64.zip")
}

$sumsPath = Join-Path $OutDir 'SHA256SUMS.txt'
[IO.File]::WriteAllLines($sumsPath, $sumLines, [Text.UTF8Encoding]::new($false))

[ordered]@{
    ok = $true
    outDir = $OutDir
    helperExe = $helperExe
    hostExe = $hostExe
    zipPath = $zipPath
    sha256Sums = $sumsPath
} | ConvertTo-Json -Depth 4

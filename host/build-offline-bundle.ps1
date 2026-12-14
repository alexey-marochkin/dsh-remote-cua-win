[CmdletBinding()]
param(
    [string]$OutDir = '',
    [string]$NodeVersion = 'v24.24.0',
    [string]$DshVersion = '0.3.0-rc.1',
    [string]$LocalNodeExe = ''
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $PSScriptRoot 'dist\offline-bundle'
}
$OutDir = [IO.Path]::GetFullPath($OutDir)

if (Test-Path -LiteralPath $OutDir) {
    Remove-Item -LiteralPath $OutDir -Recurse -Force
}

$runtimeNodeDir = Join-Path $OutDir 'runtime\node'
$runtimeDshDir = Join-Path $OutDir 'runtime\dsh'
$helperDir = Join-Path $OutDir 'helper'
$daemonDir = Join-Path $OutDir 'daemon'
foreach ($d in @($runtimeNodeDir, $runtimeDshDir, $helperDir, $daemonDir)) {
    [void][IO.Directory]::CreateDirectory($d)
}

# 1. Build C# binaries
$binOut = Join-Path $PSScriptRoot 'dist\offline-bins'
& (Join-Path $PSScriptRoot 'build-host-binaries.ps1') -OutDir $binOut | Out-Null
Copy-Item -LiteralPath (Join-Path $binOut 'helper\remote-cua-helper.exe') -Destination (Join-Path $helperDir 'remote-cua-helper.exe') -Force
Copy-Item -LiteralPath (Join-Path $binOut 'daemon\remote-cua-host.exe') -Destination (Join-Path $daemonDir 'remote-cua-host.exe') -Force

# 2. Prepare portable Node.js 24
if (-not [string]::IsNullOrWhiteSpace($LocalNodeExe) -and (Test-Path -LiteralPath $LocalNodeExe)) {
    Copy-Item -LiteralPath $LocalNodeExe -Destination (Join-Path $runtimeNodeDir 'node.exe') -Force
} else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $v = if ($NodeVersion.StartsWith('v')) { $NodeVersion } else { "v$NodeVersion" }
    $zipName = "node-$v-win-x64.zip"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("offline-node-" + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($tmp)
    try {
        $sums = Invoke-WebRequest -Uri "https://nodejs.org/dist/$v/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 30
        $sumsTxt = if ($sums.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($sums.Content) } else { [string]$sums.Content }
        $expectedHash = $null
        foreach ($line in ($sumsTxt -split "`r?`n")) {
            if ($line -match ("^([a-fA-F0-9]{64})\s+\*?" + [regex]::Escape($zipName) + "$")) {
                $expectedHash = $Matches[1].ToLowerInvariant()
                break
            }
        }
        if (-not $expectedHash) { throw "Hash for $zipName not found" }
        $zipPath = Join-Path $tmp $zipName
        Invoke-WebRequest -Uri "https://nodejs.org/dist/$v/$zipName" -OutFile $zipPath -UseBasicParsing -TimeoutSec 180 | Out-Null
        $actual = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -ne $expectedHash) { throw "Node SHA-256 mismatch: $actual != $expectedHash" }
        $ex = Join-Path $tmp 'extract'
        Expand-Archive -LiteralPath $zipPath -DestinationPath $ex -Force
        $inner = Get-ChildItem -LiteralPath $ex -Directory | Select-Object -First 1
        Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $runtimeNodeDir -Recurse -Force
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# 3. Install DSH runtime packages into offline bundle
$manifest = @{ name = 'devos-remote-cua-host-runtime'; private = $true } | ConvertTo-Json -Depth 3
[IO.File]::WriteAllText((Join-Path $runtimeDshDir 'package.json'), $manifest, [Text.UTF8Encoding]::new($false))
$npmCmd = Join-Path $runtimeNodeDir 'npm.cmd'
$oldPath = $env:PATH
try {
    $env:PATH = "$runtimeNodeDir;$oldPath"
    Push-Location $runtimeDshDir
    try {
        & $npmCmd install --no-audit --no-fund `
            "@deepseek-ai/dsh@$DshVersion" `
            "@deepseek-ai/dsh-cua-mcp@$DshVersion" `
            "@deepseek-ai/dsh-cua-windows@$DshVersion"
        if ($LASTEXITCODE -ne 0) { throw "npm install failed with $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
} finally {
    $env:PATH = $oldPath
}

# Remove unneeded cross-OS / heavy binaries if present
$macosBin = Join-Path $runtimeDshDir 'node_modules\@deepseek-ai\dsh-cua-macos'
if (Test-Path -LiteralPath $macosBin) { Remove-Item -LiteralPath $macosBin -Recurse -Force -ErrorAction SilentlyContinue }
$winNativeBin = Join-Path $runtimeDshDir 'node_modules\@deepseek-ai\dsh-cua-windows\native\bin'
if (Test-Path -LiteralPath $winNativeBin) { Remove-Item -LiteralPath $winNativeBin -Recurse -Force -ErrorAction SilentlyContinue }

$zipOut = "$OutDir.zip"
if (Test-Path -LiteralPath $zipOut) { Remove-Item -LiteralPath $zipOut -Force }
Compress-Archive -Path (Join-Path $OutDir '*') -DestinationPath $zipOut -CompressionLevel Optimal -Force
$zipHash = (Get-FileHash -LiteralPath $zipOut -Algorithm SHA256).Hash.ToLowerInvariant()

[ordered]@{
    ok = $true
    bundleDir = $OutDir
    zipPath = $zipOut
    sha256 = $zipHash
    sizeMiB = [Math]::Round(((Get-Item -LiteralPath $zipOut).Length / 1MB), 2)
} | ConvertTo-Json -Depth 4

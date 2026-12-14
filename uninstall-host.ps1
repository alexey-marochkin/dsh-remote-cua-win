[CmdletBinding()]
param(
    [string]$InstallDir = '',
    [string]$TaskName = 'DevOS-RemoteCua-SessionHost',
    [switch]$KeepLogs
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $baseLocal = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
    $InstallDir = Join-Path $baseLocal 'DevOS\remote-cua'
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir)
$currentSessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId

try {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
} catch {}

try {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
} catch {}

foreach ($procName in @('remote-cua-host', 'remote-cua-helper')) {
    Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object {
        $_.SessionId -eq $currentSessionId
    } | ForEach-Object {
        try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
}

Start-Sleep -Milliseconds 400

if (Test-Path -LiteralPath $InstallDir) {
    if ($KeepLogs) {
        Get-ChildItem -LiteralPath $InstallDir -Force | Where-Object { $_.Name -ne 'logs' } | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    } else {
        Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

[ordered]@{
    ok = $true
    removedInstallDir = $InstallDir
    keptLogs = [bool]$KeepLogs
    unregisteredTaskName = $TaskName
} | ConvertTo-Json -Depth 4

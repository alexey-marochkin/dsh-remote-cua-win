[CmdletBinding()]
param(
    [string]$InstallDir = '',
    [string]$Repo = 'alexey-marochkin/dsh-remote-cua-win',
    [string]$Branch = 'main',
    [string]$ReleaseTag = 'latest',
    [string]$NodeVersion = 'auto',
    [string]$DshVersion = '0.3.0-rc.1',
    [string]$PipePrefix = 'devos-remote-cua',
    [string]$TaskName = 'DevOS-RemoteCua-SessionHost',
    [switch]$BuildFromSource,
    [switch]$SkipScheduledTask,
    [switch]$SkipStart
)

$ErrorActionPreference = 'Stop'

# Support environment variable overrides when invoked via `irm ... | iex`
if ([string]::IsNullOrWhiteSpace($InstallDir) -and $env:REMOTE_CUA_INSTALL_DIR) { $InstallDir = $env:REMOTE_CUA_INSTALL_DIR }
if ($env:REMOTE_CUA_REPO) { $Repo = $env:REMOTE_CUA_REPO }
if ($env:REMOTE_CUA_BRANCH) { $Branch = $env:REMOTE_CUA_BRANCH }
if ($env:REMOTE_CUA_RELEASE_TAG) { $ReleaseTag = $env:REMOTE_CUA_RELEASE_TAG }
if ($env:REMOTE_CUA_NODE_VERSION) { $NodeVersion = $env:REMOTE_CUA_NODE_VERSION }
if ($env:REMOTE_CUA_DSH_VERSION) { $DshVersion = $env:REMOTE_CUA_DSH_VERSION }
if ($env:REMOTE_CUA_PIPE_PREFIX) { $PipePrefix = $env:REMOTE_CUA_PIPE_PREFIX }
if ($env:REMOTE_CUA_TASK_NAME) { $TaskName = $env:REMOTE_CUA_TASK_NAME }
if ($env:REMOTE_CUA_BUILD_FROM_SOURCE -match '^(1|true|yes)$') { $BuildFromSource = $true }
if ($env:REMOTE_CUA_SKIP_SCHEDULED_TASK -match '^(1|true|yes)$') { $SkipScheduledTask = $true }
if ($env:REMOTE_CUA_SKIP_START -match '^(1|true|yes)$') { $SkipStart = $true }

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $baseLocal = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
    $InstallDir = Join-Path $baseLocal 'DevOS\remote-cua'
}
$InstallDir = [IO.Path]::GetFullPath($InstallDir)

if ($PipePrefix -notmatch '^[A-Za-z0-9_-]{1,48}$') {
    throw "Invalid PipePrefix '$PipePrefix'. Allowed characters: [A-Za-z0-9_-]."
}

if (-not [Environment]::Is64BitOperatingSystem) {
    throw 'Only 64-bit Windows (x64) is supported.'
}

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch {}

function Invoke-WebGetText([string]$Url) {
    $params = @{
        Uri = $Url
        TimeoutSec = 30
        Headers = @{ 'User-Agent' = 'devos-dsh-remote-cua-installer/0.1.0' }
    }
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $params['UseBasicParsing'] = $true
    }
    $resp = Invoke-WebRequest @params
    if ($resp.Content -is [byte[]]) {
        return [Text.Encoding]::UTF8.GetString($resp.Content)
    }
    return [string]$resp.Content
}

function Invoke-WebDownload([string]$Url, [string]$OutFile) {
    $params = @{
        Uri = $Url
        OutFile = $OutFile
        TimeoutSec = 180
        Headers = @{ 'User-Agent' = 'devos-dsh-remote-cua-installer/0.1.0' }
    }
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        $params['UseBasicParsing'] = $true
    }
    Invoke-WebRequest @params | Out-Null
}

function Resolve-Node24Version([string]$Requested) {
    if (-not [string]::IsNullOrWhiteSpace($Requested) -and $Requested -ne 'auto') {
        $v = $Requested.Trim()
        if (-not $v.StartsWith('v')) { $v = "v$v" }
        return $v
    }
    $minVer = [version]'24.22.3'
    try {
        $json = Invoke-WebGetText 'https://nodejs.org/dist/index.json'
        $items = $json | ConvertFrom-Json
        $best = $null
        $bestStr = $null
        foreach ($item in $items) {
            if ($item.version -match '^v(24\.\d+\.\d+)$') {
                $parsed = [version]$Matches[1]
                if ($parsed -ge $minVer -and ($null -eq $best -or $parsed -gt $best)) {
                    $best = $parsed
                    $bestStr = $item.version
                }
            }
        }
        if ($bestStr) { return $bestStr }
    } catch {
        Write-Warning "Could not query nodejs.org/dist/index.json; falling back to v24.24.0. Detail: $($_.Exception.Message)"
    }
    return 'v24.24.0'
}

function Set-StrictOwnerDirAcl([string]$DirPath) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    $userSid = $me.User
    $sysSid = New-Object System.Security.Principal.SecurityIdentifier([Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
    $acl = New-Object System.Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
    $prop = [System.Security.AccessControl.PropagationFlags]::None
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, $full, $inherit, $prop, $allow)))
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, $full, $inherit, $prop, $allow)))
    Set-Acl -LiteralPath $DirPath -AclObject $acl
}

function Stop-ExistingHostProcesses([string]$TargetTaskName, [int]$CurrentSessionId) {
    try { Stop-ScheduledTask -TaskName $TargetTaskName -ErrorAction SilentlyContinue } catch {}
    foreach ($procName in @('remote-cua-host', 'remote-cua-helper')) {
        Get-Process -Name $procName -ErrorAction SilentlyContinue | Where-Object {
            $_.SessionId -eq $CurrentSessionId
        } | ForEach-Object {
            try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch {}
        }
    }
    Start-Sleep -Milliseconds 350
}

function Compile-HostFromSources([string]$HelperSrc, [string]$HostSrc, [string]$HelperOut, [string]$HostOut) {
    $fxDir = Join-Path ($env:WINDIR) 'Microsoft.NET\Framework64\v4.0.30319'
    $csc = Join-Path $fxDir 'csc.exe'
    if (-not (Test-Path -LiteralPath $csc)) {
        throw "NET Framework 4.8 compiler not found: $csc"
    }
    $wpfDir = Join-Path $fxDir 'WPF'
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $HelperOut))
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $HostOut))

    Write-Host 'Compiling remote-cua-helper.exe from C# source...'
    & $csc /nologo /target:exe /optimize+ /platform:x64 `
        /r:"$(Join-Path $wpfDir 'UIAutomationClient.dll')" `
        /r:"$(Join-Path $wpfDir 'UIAutomationTypes.dll')" `
        /r:"$(Join-Path $wpfDir 'WindowsBase.dll')" `
        /r:System.Drawing.dll `
        /r:System.Windows.Forms.dll `
        /r:System.Web.Extensions.dll `
        /out:"$HelperOut" `
        "$HelperSrc"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile RemoteCuaHelper.cs (exit code $LASTEXITCODE)"
    }

    Write-Host 'Compiling remote-cua-host.exe from C# source...'
    & $csc /nologo /target:winexe /optimize+ /platform:x64 `
        /r:System.Web.Extensions.dll `
        /out:"$HostOut" `
        "$HostSrc"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile RemoteCuaSessionHost.cs (exit code $LASTEXITCODE)"
    }
}

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$userName = $me.Name
$sidStr = $me.User.Value
$currentSessionId = [System.Diagnostics.Process]::GetCurrentProcess().SessionId

Write-Host "Installing DevOS Remote Windows CUA Host into: $InstallDir"
if ($currentSessionId -le 0) {
    Write-Warning 'Installer is running in Session 0. Scheduled Task registration requires an interactive user session to start immediately.'
}

[void][IO.Directory]::CreateDirectory($InstallDir)
Set-StrictOwnerDirAcl $InstallDir

Stop-ExistingHostProcesses -TargetTaskName $TaskName -CurrentSessionId $currentSessionId

$runtimeNodeDir = Join-Path $InstallDir 'runtime\node'
$runtimeDshDir = Join-Path $InstallDir 'runtime\dsh'
$helperDir = Join-Path $InstallDir 'helper'
$daemonDir = Join-Path $InstallDir 'daemon'
$dshHomeDir = Join-Path $InstallDir 'dsh-home'
$profDir = Join-Path $dshHomeDir 'profiles\cua-mcp'
$wsDir = Join-Path $dshHomeDir 'cua-mcp\workspace'
$logsDir = Join-Path $InstallDir 'logs'

foreach ($d in @($runtimeNodeDir, $runtimeDshDir, $helperDir, $daemonDir, $profDir, $wsDir, $logsDir)) {
    [void][IO.Directory]::CreateDirectory($d)
}

$tempStage = Join-Path ([IO.Path]::GetTempPath()) ("remote-cua-install-" + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($tempStage)

try {
    # 1. Install isolated portable Node.js 24 LTS with SHA-256 verification
    $resolvedNodeVer = Resolve-Node24Version $NodeVersion
    $nodeExe = Join-Path $runtimeNodeDir 'node.exe'
    $needNodeInstall = $true
    if (Test-Path -LiteralPath $nodeExe) {
        try {
            $existingVer = (& $nodeExe -v).Trim()
            if ($existingVer -eq $resolvedNodeVer) {
                $needNodeInstall = $false
                Write-Host "Portable Node.js $existingVer already present; skipping download."
            }
        } catch {}
    }

    if ($needNodeInstall) {
        $zipName = "node-$resolvedNodeVer-win-x64.zip"
        $nodeZipUrl = "https://nodejs.org/dist/$resolvedNodeVer/$zipName"
        $sumsUrl = "https://nodejs.org/dist/$resolvedNodeVer/SHASUMS256.txt"
        Write-Host "Downloading Node.js $resolvedNodeVer ($zipName)..."
        $sumsText = Invoke-WebGetText $sumsUrl
        $expectedNodeHash = $null
        foreach ($line in ($sumsText -split "`r?`n")) {
            if ($line -match ("^([a-fA-F0-9]{64})\s+\*?" + [regex]::Escape($zipName) + "$")) {
                $expectedNodeHash = $Matches[1].ToLowerInvariant()
                break
            }
        }
        if (-not $expectedNodeHash) {
            throw "SHA-256 entry for $zipName not found in $sumsUrl"
        }

        $nodeZipPath = Join-Path $tempStage $zipName
        Invoke-WebDownload -Url $nodeZipUrl -OutFile $nodeZipPath
        $actualNodeHash = (Get-FileHash -LiteralPath $nodeZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualNodeHash -ne $expectedNodeHash) {
            throw "Node.js SHA-256 mismatch! Expected $expectedNodeHash, got $actualNodeHash"
        }

        $nodeExtract = Join-Path $tempStage 'node-extract'
        Expand-Archive -LiteralPath $nodeZipPath -DestinationPath $nodeExtract -Force
        $innerDir = Get-ChildItem -LiteralPath $nodeExtract -Directory | Select-Object -First 1
        if (-not $innerDir) {
            throw 'Unexpected Node.js archive layout.'
        }

        if (Test-Path -LiteralPath $runtimeNodeDir) {
            Remove-Item -LiteralPath $runtimeNodeDir -Recurse -Force
        }
        [void][IO.Directory]::CreateDirectory($runtimeNodeDir)
        Copy-Item -Path (Join-Path $innerDir.FullName '*') -Destination $runtimeNodeDir -Recurse -Force
        Write-Host "Portable Node.js $resolvedNodeVer installed and verified."
    }

    # 2. Install official MIT @deepseek-ai/dsh + cua-mcp + cua-windows packages via npm
    $dshPkgManifest = @{
        name = 'devos-remote-cua-host-runtime'
        private = $true
    } | ConvertTo-Json -Depth 3
    [IO.File]::WriteAllText((Join-Path $runtimeDshDir 'package.json'), $dshPkgManifest, [Text.UTF8Encoding]::new($false))

    $npmCmd = Join-Path $runtimeNodeDir 'npm.cmd'
    if (-not (Test-Path -LiteralPath $npmCmd)) {
        throw "npm.cmd not found inside portable Node.js directory: $npmCmd"
    }

    Write-Host "Installing @deepseek-ai/dsh@$DshVersion, @deepseek-ai/dsh-cua-mcp@$DshVersion, @deepseek-ai/dsh-cua-windows@$DshVersion..."
    $oldPath = $env:PATH
    try {
        $env:PATH = "$runtimeNodeDir;$oldPath"
        Push-Location $runtimeDshDir
        try {
            & $npmCmd install --no-audit --no-fund `
                "@deepseek-ai/dsh@$DshVersion" `
                "@deepseek-ai/dsh-cua-mcp@$DshVersion" `
                "@deepseek-ai/dsh-cua-windows@$DshVersion"
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed with exit code $LASTEXITCODE"
            }
        } finally {
            Pop-Location
        }
    } finally {
        $env:PATH = $oldPath
    }

    $dshBinJs = Join-Path $runtimeDshDir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    if (-not (Test-Path -LiteralPath $dshBinJs)) {
        throw "Expected DSH CLI entry missing after npm install: $dshBinJs"
    }

    # 3. Install helper & session host executables (from GitHub Releases with SHA-256, or build from C# sources)
    $helperExe = Join-Path $helperDir 'remote-cua-helper.exe'
    $hostExe = Join-Path $daemonDir 'remote-cua-host.exe'
    $binariesReady = $false

    if (-not $BuildFromSource) {
        $releaseBase = if ($ReleaseTag -eq 'latest') {
            "https://github.com/$Repo/releases/latest/download"
        } else {
            "https://github.com/$Repo/releases/download/$ReleaseTag"
        }
        try {
            Write-Host "Checking prebuilt host binaries in GitHub Releases ($releaseBase)..."
            $relSumsText = Invoke-WebGetText "$releaseBase/SHA256SUMS.txt"
            $relSums = @{}
            foreach ($line in ($relSumsText -split "`r?`n")) {
                if ($line -match '^([a-fA-F0-9]{64})\s+\*?(.+)$') {
                    $relSums[$Matches[2].Trim()] = $Matches[1].ToLowerInvariant()
                }
            }
            $zipAssetName = 'remote-cua-host-binaries-win-x64.zip'
            if (-not $relSums.ContainsKey($zipAssetName)) {
                throw "Asset $zipAssetName missing from SHA256SUMS.txt"
            }
            $relZipPath = Join-Path $tempStage $zipAssetName
            Invoke-WebDownload -Url "$releaseBase/$zipAssetName" -OutFile $relZipPath
            $actualRelZipHash = (Get-FileHash -LiteralPath $relZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualRelZipHash -ne $relSums[$zipAssetName]) {
                throw "Release archive SHA-256 mismatch!"
            }
            $binExtract = Join-Path $tempStage 'bin-extract'
            Expand-Archive -LiteralPath $relZipPath -DestinationPath $binExtract -Force
            $dlHelper = Join-Path $binExtract 'helper\remote-cua-helper.exe'
            $dlHost = Join-Path $binExtract 'daemon\remote-cua-host.exe'
            if ($relSums.ContainsKey('helper/remote-cua-helper.exe')) {
                $h1 = (Get-FileHash -LiteralPath $dlHelper -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($h1 -ne $relSums['helper/remote-cua-helper.exe']) { throw 'remote-cua-helper.exe SHA-256 mismatch!' }
            }
            if ($relSums.ContainsKey('daemon/remote-cua-host.exe')) {
                $h2 = (Get-FileHash -LiteralPath $dlHost -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($h2 -ne $relSums['daemon/remote-cua-host.exe']) { throw 'remote-cua-host.exe SHA-256 mismatch!' }
            }
            Copy-Item -LiteralPath $dlHelper -Destination $helperExe -Force
            Copy-Item -LiteralPath $dlHost -Destination $hostExe -Force
            $binariesReady = $true
            Write-Host 'Prebuilt host binaries downloaded and SHA-256 verified.'
        } catch {
            Write-Warning "Prebuilt release download unavailable ($($_.Exception.Message)); falling back to on-host .NET 4.8 compilation."
        }
    }

    if (-not $binariesReady) {
        $localHelperSrc = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'host\src\RemoteCuaHelper.cs' } else { '' }
        $localHostSrc = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'host\src\RemoteCuaSessionHost.cs' } else { '' }
        if ($localHelperSrc -and (Test-Path -LiteralPath $localHelperSrc) -and (Test-Path -LiteralPath $localHostSrc)) {
            $helperSrcFile = $localHelperSrc
            $hostSrcFile = $localHostSrc
        } else {
            $rawBase = "https://raw.githubusercontent.com/$Repo/$Branch/host/src"
            $helperSrcFile = Join-Path $tempStage 'RemoteCuaHelper.cs'
            $hostSrcFile = Join-Path $tempStage 'RemoteCuaSessionHost.cs'
            Write-Host "Downloading C# sources from $rawBase..."
            Invoke-WebDownload -Url "$rawBase/RemoteCuaHelper.cs" -OutFile $helperSrcFile
            Invoke-WebDownload -Url "$rawBase/RemoteCuaSessionHost.cs" -OutFile $hostSrcFile
        }
        Compile-HostFromSources -HelperSrc $helperSrcFile -HostSrc $hostSrcFile -HelperOut $helperExe -HostOut $hostExe
    }

    # 4. Write isolated cua-mcp profile configuration with helperPath
    $profilePkgJson = @'
{
  "name": "dsh-profile-cua-mcp",
  "private": true,
  "dependencies": {},
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-cua-mcp"]
    }
  }
}
'@
    [IO.File]::WriteAllText((Join-Path $profDir 'package.json'), $profilePkgJson, [Text.UTF8Encoding]::new($false))

    $helperEscaped = $helperExe.Replace('\', '\\')
    $patchYml = @"
- id: cua-mcp-provider-windows
  config:
    agentPreset: ptc
    screenshotTarget:
      longEdge: 2048
      maxBytes: 2097152
    helperPath: "$helperEscaped"
"@
    [IO.File]::WriteAllText((Join-Path $profDir 'cordis.patch.yml'), $patchYml, [Text.UTF8Encoding]::new($false))

    # 5. Register Scheduled Task in interactive user session
    $taskRunLevel = 'skipped'
    if (-not $SkipScheduledTask) {
        try { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue } catch {}

        $action = New-ScheduledTaskAction -Execute $hostExe -Argument "`"$InstallDir`" `"$PipePrefix`"" -WorkingDirectory $InstallDir
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
        $settings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -MultipleInstances IgnoreNew

        try {
            $principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Highest
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
            $taskRunLevel = 'Highest'
        } catch {
            $principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Limited
            Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
            $taskRunLevel = 'Limited'
            Write-Warning 'Registered Scheduled Task with Limited privileges (elevated admin session not present); UIA control of elevated apps may require running installer elevated.'
        }
    }

    # 6. Start session host and verify Named Pipe status
    $pipeName = "$PipePrefix-$sidStr"
    $pipeStatus = $null
    if (-not $SkipScheduledTask -and -not $SkipStart) {
        if ($currentSessionId -gt 0) {
            Start-ScheduledTask -TaskName $TaskName
            $dl = [DateTime]::UtcNow.AddSeconds(15)
            while ([DateTime]::UtcNow -lt $dl) {
                $client = New-Object System.IO.Pipes.NamedPipeClientStream('.', $pipeName, [System.IO.Pipes.PipeDirection]::InOut)
                try {
                    $client.Connect(800)
                    $reqBytes = [Text.Encoding]::UTF8.GetBytes('{"op":"status"}' + "`n")
                    $client.Write($reqBytes, 0, $reqBytes.Length)
                    $client.Flush()
                    $sr = New-Object System.IO.StreamReader($client, [Text.Encoding]::UTF8)
                    $line = $sr.ReadLine()
                    if ($line) {
                        $pipeStatus = $line | ConvertFrom-Json
                        break
                    }
                } catch {
                    Start-Sleep -Milliseconds 300
                } finally {
                    $client.Dispose()
                }
            }
        }
    }

    # 7. Inspect WinRM status for operator guidance
    $winrmServiceStatus = 'unknown'
    $winrmListeners = @()
    try {
        $svc = Get-Service -Name WinRM -ErrorAction Stop
        $winrmServiceStatus = [string]$svc.Status
        if ($svc.Status -eq 'Running') {
            $rawListeners = & winrm enumerate winrm/config/listener 2>$null
            foreach ($l in $rawListeners) {
                if ($l -match '^\s*(Transport|Port)\s*=\s*(.+)$') {
                    $winrmListeners += "$($Matches[1])=$($Matches[2].Trim())"
                }
            }
        }
    } catch {}

    $summary = [ordered]@{
        ok = $true
        installDir = $InstallDir
        nodeVersion = (& $nodeExe -v).Trim()
        dshVersion = $DshVersion
        helperExe = $helperExe
        hostExe = $hostExe
        scheduledTaskName = $TaskName
        scheduledTaskRunLevel = $taskRunLevel
        pipeName = "\\.\pipe\$pipeName"
        sessionHostStatus = $pipeStatus
        winrmServiceStatus = $winrmServiceStatus
        winrmListeners = ($winrmListeners -join '; ')
        clientSetupHint = [ordered]@{
            host = [System.Net.Dns]::GetHostName()
            port = 5985
            pipePrefix = $PipePrefix
            taskName = $TaskName
        }
    }

    $summary | ConvertTo-Json -Depth 6
    if ($winrmServiceStatus -ne 'Running') {
        Write-Warning 'WinRM service is not running on this machine. Run "Enable-PSRemoting -Force" in an elevated PowerShell window so remote DSH clients can connect.'
    }
} finally {
    if (Test-Path -LiteralPath $tempStage) {
        Remove-Item -LiteralPath $tempStage -Recurse -Force -ErrorAction SilentlyContinue
    }
}

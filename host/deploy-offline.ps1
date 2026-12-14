[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$TargetHost,

    [Parameter(Mandatory = $true)]
    [string]$ZipPath,

    [string]$RemoteRoot = '',
    [string]$CredentialPath = '',
    [int]$Port = 5985,
    [switch]$UseSsl,
    [switch]$SkipCaCheck,
    [switch]$SkipCnCheck,
    [ValidateSet('Negotiate', 'Kerberos', 'Basic', 'Credssp', 'Default')]
    [string]$Auth = 'Negotiate',
    [string]$PipePrefix = 'devos-remote-cua',
    [string]$TaskName = 'DevOS-RemoteCua-SessionHost'
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ZipPath)) {
    throw "Offline bundle archive not found: $ZipPath"
}
$expectedSha256 = (Get-FileHash -LiteralPath $ZipPath -Algorithm SHA256).Hash

$credential = $null
if (-not [string]::IsNullOrWhiteSpace($CredentialPath)) {
    if (-not (Test-Path -LiteralPath $CredentialPath)) {
        throw "Saved credential file not found: $CredentialPath"
    }
    $credential = Import-Clixml -LiteralPath $CredentialPath
}

$sessionOpts = New-PSSessionOption -OpenTimeout 20000 -OperationTimeout 180000
if ($SkipCaCheck) { $sessionOpts.SkipCACheck = $true }
if ($SkipCnCheck) { $sessionOpts.SkipCNCheck = $true }

$sessParams = @{
    ComputerName = $TargetHost
    Port = $Port
    Authentication = $Auth
    SessionOption = $sessionOpts
    ConfigurationName = 'Microsoft.PowerShell'
    ErrorAction = 'Stop'
}
if ($UseSsl) { $sessParams['UseSSL'] = $true }
if ($null -ne $credential) { $sessParams['Credential'] = $credential }

Write-Host "Connecting to $TargetHost via WinRM..."
$session = New-PSSession @sessParams

try {
    $resolvedRoot = Invoke-Command -Session $session -ArgumentList @($RemoteRoot, $TaskName) -ScriptBlock {
        param($ReqRoot, $TargetTask)
        $ErrorActionPreference = 'Stop'
        $me = [Security.Principal.WindowsIdentity]::GetCurrent()
        $userSid = $me.User

        if ([string]::IsNullOrWhiteSpace($ReqRoot)) {
            $baseLocal = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME 'AppData\Local' }
            $ReqRoot = Join-Path $baseLocal 'DevOS\remote-cua'
        }
        $ReqRoot = [IO.Path]::GetFullPath($ReqRoot)
        $parentDir = Split-Path -Parent $ReqRoot
        [void][IO.Directory]::CreateDirectory($parentDir)

        $acl = New-Object System.Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true, $false)
        $inherit = [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
        $prop = [System.Security.AccessControl.PropagationFlags]::None
        $full = [System.Security.AccessControl.FileSystemRights]::FullControl
        $allow = [System.Security.AccessControl.AccessControlType]::Allow
        $sysSid = New-Object System.Security.Principal.SecurityIdentifier([Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, $full, $inherit, $prop, $allow)))
        $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, $full, $inherit, $prop, $allow)))
        Set-Acl -LiteralPath $parentDir -AclObject $acl

        try { Stop-ScheduledTask -TaskName $TargetTask -ErrorAction SilentlyContinue } catch {}
        foreach ($pName in @('remote-cua-host', 'remote-cua-helper')) {
            Get-Process -Name $pName -ErrorAction SilentlyContinue | ForEach-Object {
                try { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue } catch {}
            }
        }
        Start-Sleep -Milliseconds 300
        return $ReqRoot
    }

    $remoteZipPath = Join-Path (Split-Path -Parent $resolvedRoot) 'remote-cua-offline.zip.tmp'
    Invoke-Command -Session $session -ArgumentList @($remoteZipPath) -ScriptBlock {
        param($TmpZip)
        Remove-Item -LiteralPath $TmpZip -Force -ErrorAction SilentlyContinue
    }

    $fs = [IO.File]::OpenRead($ZipPath)
    try {
        $chunkSize = 5 * 1024 * 1024
        $buf = New-Object byte[] $chunkSize
        $totalSent = 0L
        $totalLen = $fs.Length
        while (($read = $fs.Read($buf, 0, $buf.Length)) -gt 0) {
            $b64 = [Convert]::ToBase64String($buf, 0, $read)
            Invoke-Command -Session $session -ArgumentList @($remoteZipPath, $b64) -ScriptBlock {
                param($Dst, [string]$B64Chunk)
                $bytes = [Convert]::FromBase64String($B64Chunk)
                $out = [IO.File]::Open($Dst, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::None)
                try { $out.Write($bytes, 0, $bytes.Length) } finally { $out.Dispose() }
            }
            $totalSent += $read
            $pct = [Math]::Round(($totalSent * 100.0) / [Math]::Max(1, $totalLen), 1)
            Write-Host "Uploaded $totalSent / $totalLen bytes ($pct%)"
        }
    } finally {
        $fs.Dispose()
    }

    $report = Invoke-Command -Session $session -ArgumentList @($resolvedRoot, $remoteZipPath, $expectedSha256, $PipePrefix, $TaskName) -ScriptBlock {
        param($Root, $TmpZip, $ExpectedHash, $Prefix, $TargetTask)
        $ErrorActionPreference = 'Stop'
        $actualHash = (Get-FileHash -LiteralPath $TmpZip -Algorithm SHA256).Hash
        if ($actualHash -ne $ExpectedHash) {
            throw "Uploaded ZIP SHA-256 mismatch: $actualHash != $ExpectedHash"
        }

        if (Test-Path -LiteralPath $Root) {
            foreach ($sub in @('runtime', 'helper', 'daemon')) {
                $p = Join-Path $Root $sub
                if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
            }
        } else {
            [void][IO.Directory]::CreateDirectory($Root)
        }

        Expand-Archive -LiteralPath $TmpZip -DestinationPath $Root -Force
        Remove-Item -LiteralPath $TmpZip -Force -ErrorAction SilentlyContinue

        $portableNode = Join-Path $Root 'runtime\node\node.exe'
        $portableNodeVer = (& $portableNode -v).Trim()

        $dshHome = Join-Path $Root 'dsh-home'
        $profDir = Join-Path $dshHome 'profiles\cua-mcp'
        $wsDir = Join-Path $dshHome 'cua-mcp\workspace'
        $logsDir = Join-Path $Root 'logs'
        [void][IO.Directory]::CreateDirectory($profDir)
        [void][IO.Directory]::CreateDirectory($wsDir)
        [void][IO.Directory]::CreateDirectory($logsDir)

        $pkgJson = @'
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
        [IO.File]::WriteAllText((Join-Path $profDir 'package.json'), $pkgJson, [Text.UTF8Encoding]::new($false))

        $helperExe = Join-Path $Root 'helper\remote-cua-helper.exe'
        $helperEsc = $helperExe.Replace('\', '\\')
        $patchYml = @"
- id: cua-mcp-provider-windows
  config:
    agentPreset: ptc
    screenshotTarget:
      longEdge: 2048
      maxBytes: 2097152
    helperPath: "$helperEsc"
"@
        [IO.File]::WriteAllText((Join-Path $profDir 'cordis.patch.yml'), $patchYml, [Text.UTF8Encoding]::new($false))

        $me = [Security.Principal.WindowsIdentity]::GetCurrent()
        $userName = $me.Name
        $sidStr = $me.User.Value
        $daemonExe = Join-Path $Root 'daemon\remote-cua-host.exe'

        try { Unregister-ScheduledTask -TaskName $TargetTask -Confirm:$false -ErrorAction SilentlyContinue } catch {}
        $action = New-ScheduledTaskAction -Execute $daemonExe -Argument "`"$Root`" `"$Prefix`"" -WorkingDirectory $Root
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
        $principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Highest
        $settings = New-ScheduledTaskSettingsSet `
            -AllowStartIfOnBatteries `
            -DontStopIfGoingOnBatteries `
            -ExecutionTimeLimit ([TimeSpan]::Zero) `
            -MultipleInstances IgnoreNew
        Register-ScheduledTask -TaskName $TargetTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
        Start-ScheduledTask -TaskName $TargetTask

        $pipeName = "$Prefix-$sidStr"
        $pipeStatus = $null
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while ([DateTime]::UtcNow -lt $deadline) {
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

        [ordered]@{
            deployedRoot = $Root
            sha256Verified = ($actualHash -eq $ExpectedHash)
            portableNodeVersion = $portableNodeVer
            scheduledTaskName = $TargetTask
            pipeName = "\\.\pipe\$pipeName"
            sessionHostStatus = $pipeStatus
        } | ConvertTo-Json -Depth 6
    }

    $report
} finally {
    Remove-PSSession -Session $session -ErrorAction SilentlyContinue
}

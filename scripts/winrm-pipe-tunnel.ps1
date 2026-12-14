[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Status', 'Mcp')]
    [string]$Mode,

    [Parameter(Mandatory = $true)]
    [string]$TargetHost,

    [int]$Port = 5985,

    [switch]$UseSsl,

    [switch]$SkipCaCheck,

    [switch]$SkipCnCheck,

    [ValidateSet('Negotiate', 'Kerberos', 'Basic', 'Credssp', 'Default')]
    [string]$Auth = 'Negotiate',

    [string]$CredentialPath = '',

    [string]$PipePrefix = 'devos-remote-cua',

    [string]$TaskName = 'DevOS-RemoteCua-SessionHost'
)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$credential = $null
if (-not [string]::IsNullOrWhiteSpace($CredentialPath)) {
    if (-not (Test-Path -LiteralPath $CredentialPath)) {
        throw "Saved credential file not found: $CredentialPath"
    }
    $credential = Import-Clixml -LiteralPath $CredentialPath
}

$scheme = if ($UseSsl) { 'https' } else { 'http' }
$formattedHost = $TargetHost.Trim()
if ($formattedHost.Contains(':') -and -not $formattedHost.StartsWith('[')) {
    $formattedHost = "[$formattedHost]"
}

$uri = [Uri]("${scheme}://${formattedHost}:${Port}/wsman")
$connInfo = if ($null -ne $credential) {
    New-Object System.Management.Automation.Runspaces.WSManConnectionInfo(
        $uri,
        'http://schemas.microsoft.com/powershell/Microsoft.PowerShell',
        $credential
    )
} else {
    New-Object System.Management.Automation.Runspaces.WSManConnectionInfo(
        $uri,
        'http://schemas.microsoft.com/powershell/Microsoft.PowerShell'
    )
}

$connInfo.AuthenticationMechanism = [System.Management.Automation.Runspaces.AuthenticationMechanism]::$Auth
$connInfo.OpenTimeout = 20000
$connInfo.OperationTimeout = 180000
if ($SkipCaCheck) { $connInfo.SkipCACheck = $true }
if ($SkipCnCheck) { $connInfo.SkipCNCheck = $true }

if ($Mode -eq 'Status') {
    $rs = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspace($connInfo)
    $rs.Open()
    try {
        $ps = [System.Management.Automation.PowerShell]::Create()
        $ps.Runspace = $rs
        [void]$ps.AddScript(@'
param([string]$PipePrefix, [string]$TaskName)
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = $me.Name
$sid = $me.User.Value
$pipeName = "$PipePrefix-$sid"

function Query-HostStatus([string]$pName, [int]$timeoutMs) {
    $c = New-Object System.IO.Pipes.NamedPipeClientStream('.', $pName, [System.IO.Pipes.PipeDirection]::InOut)
    try {
        $c.Connect($timeoutMs)
        $req = [Text.Encoding]::UTF8.GetBytes('{"op":"status"}' + "`n")
        $c.Write($req, 0, $req.Length)
        $c.Flush()
        $sr = New-Object System.IO.StreamReader($c, [Text.Encoding]::UTF8)
        return $sr.ReadLine()
    } finally {
        $c.Dispose()
    }
}

try {
    return (Query-HostStatus $pipeName 800)
} catch {
    $userProcs = @(Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object { $_.UserName -eq $name -and $_.SessionId -gt 0 })
    if ($userProcs.Count -eq 0) {
        return '{"ok":false,"error":"NO_USER_SESSION","message":"No active or disconnected interactive Windows session found for this user on the target host."}'
    }
    try { Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop } catch {}
    $dl = [DateTime]::UtcNow.AddSeconds(8)
    while ([DateTime]::UtcNow -lt $dl) {
        try { return (Query-HostStatus $pipeName 700) } catch { Start-Sleep -Milliseconds 250 }
    }
    return ('{"ok":false,"error":"HOST_UNREACHABLE","message":"Could not connect to Named Pipe ' + $pipeName + ' in user session. Ensure install-host.ps1 was executed inside the interactive Windows session."}')
}
'@).AddArgument($PipePrefix).AddArgument($TaskName)

        $res = $ps.Invoke()
        if ($res -and $res.Count -gt 0) {
            [Console]::Out.WriteLine([string]$res[0])
            [Console]::Out.Flush()
        }
    } finally {
        $rs.Dispose()
    }
    exit 0
}

# Compiled C# event pump for PSDataCollection.DataAdded (runs on background PSRP thread)
if (-not ('RemoteCuaPsrpPump' -as [type])) {
    Add-Type -ReferencedAssemblies 'System.Management.Automation' -TypeDefinition @'
using System;
using System.Management.Automation;
using System.Threading;

public sealed class RemoteCuaPsrpPump
{
    public readonly ManualResetEventSlim Ready = new ManualResetEventSlim(false);
    private readonly object writeGate = new object();

    public void Attach(PSDataCollection<PSObject> col)
    {
        col.DataAdded += OnDataAdded;
    }

    private void OnDataAdded(object sender, DataAddedEventArgs e)
    {
        var col = (PSDataCollection<PSObject>)sender;
        PSObject item = col[e.Index];
        if (item == null) return;
        string val = item.ToString();
        if (val.StartsWith("__REMOTE_CUA_TUNNEL_READY__ ", StringComparison.Ordinal))
        {
            Ready.Set();
            return;
        }
        lock (writeGate)
        {
            Console.Out.Write(val + "\n");
            Console.Out.Flush();
        }
    }
}
'@
}

$pool = [System.Management.Automation.Runspaces.RunspaceFactory]::CreateRunspacePool(1, 2, $connInfo)
$pool.Open()

$connId = [guid]::NewGuid().ToString('N')
$pump = New-Object RemoteCuaPsrpPump

$psOut = [System.Management.Automation.PowerShell]::Create()
$psOut.RunspacePool = $pool
[void]$psOut.AddScript(@'
param([string]$ConnId, [string]$PipePrefix, [string]$TaskName)
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$name = $me.Name
$sid = $me.User.Value
$pipeName = "$PipePrefix-$sid"

$pipe = $null
for ($attempt = 0; $attempt -lt 2; $attempt++) {
    $c = New-Object System.IO.Pipes.NamedPipeClientStream('.', $pipeName, [System.IO.Pipes.PipeDirection]::InOut)
    try {
        $c.Connect(1500)
        $pipe = $c
        break
    } catch {
        $c.Dispose()
        if ($attempt -eq 0) {
            $uProcs = @(Get-Process -IncludeUserName -ErrorAction SilentlyContinue | Where-Object { $_.UserName -eq $name -and $_.SessionId -gt 0 })
            if ($uProcs.Count -eq 0) {
                throw "NO_USER_SESSION: No active or WTSDisconnected user session found for $name on remote host."
            }
            Start-ScheduledTask -TaskName $TaskName
            Start-Sleep -Seconds 2
        } else {
            throw
        }
    }
}

try {
    $hello = [Text.Encoding]::UTF8.GetBytes(('{"op":"mcp","connId":"' + $ConnId + '"}') + "`n")
    $pipe.Write($hello, 0, $hello.Length)
    $pipe.Flush()

    $sr = New-Object System.IO.StreamReader($pipe, [Text.Encoding]::UTF8)
    $ack = $sr.ReadLine()
    if (-not $ack -or $ack -notmatch '"ok"\s*:\s*true') {
        throw "RemoteCuaSessionHost MCP handshake failed: $ack"
    }
    Write-Output ("__REMOTE_CUA_TUNNEL_READY__ " + $ack)

    while (($line = $sr.ReadLine()) -ne $null) {
        Write-Output $line
    }
} finally {
    if ($pipe) { $pipe.Dispose() }
}
'@).AddArgument($connId).AddArgument($PipePrefix).AddArgument($TaskName)

$outCol = New-Object 'System.Management.Automation.PSDataCollection[PSObject]'
$pump.Attach($outCol)
$outAsync = $psOut.BeginInvoke([System.Management.Automation.PSDataCollection[PSObject]]$null, $outCol)

$psIn = $null
$inCol = $null
try {
    $waitStart = [DateTime]::UtcNow
    while (-not $pump.Ready.Wait(150)) {
        if ($outAsync.IsCompleted) {
            $errText = ($psOut.Streams.Error | Out-String)
            try { [void]$psOut.EndInvoke($outAsync) } catch { $errText += ' ' + $_.Exception.Message }
            throw ("Remote MCP stdout stream ended before readiness: " + $errText)
        }
        if (([DateTime]::UtcNow - $waitStart).TotalSeconds -gt 25) {
            throw 'Timed out waiting for __REMOTE_CUA_TUNNEL_READY__'
        }
    }

    $inCol = New-Object 'System.Management.Automation.PSDataCollection[string]'
    $psIn = [System.Management.Automation.PowerShell]::Create()
    $psIn.RunspacePool = $pool
    [void]$psIn.AddScript(@'
param([string]$ConnId, [string]$PipePrefix)
begin {
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $pipeName = "$PipePrefix-$sid"
    $script:inPipe = New-Object System.IO.Pipes.NamedPipeClientStream('.', $pipeName, [System.IO.Pipes.PipeDirection]::InOut)
    $script:inPipe.Connect(5000)
    $hdr = [Text.Encoding]::UTF8.GetBytes(('{"op":"mcp-stdin","connId":"' + $ConnId + '"}') + "`n")
    $script:inPipe.Write($hdr, 0, $hdr.Length)
    $script:inPipe.Flush()
    $sr = New-Object System.IO.StreamReader($script:inPipe, [Text.Encoding]::UTF8, $false, 1024, $true)
    $ack = $sr.ReadLine()
    if (-not $ack -or $ack -notmatch '"ok"\s*:\s*true') {
        throw "mcp-stdin attach failed: $ack"
    }
    $script:sw = New-Object System.IO.StreamWriter($script:inPipe, [Text.UTF8Encoding]::new($false), 8192, $true)
    $script:sw.AutoFlush = $true
}
process {
    if ($null -ne $_) {
        $script:sw.WriteLine([string]$_)
    }
}
end {
    if ($script:sw) { try { $script:sw.Dispose() } catch {} }
    if ($script:inPipe) { try { $script:inPipe.Dispose() } catch {} }
}
'@).AddArgument($connId).AddArgument($PipePrefix)

    $inAsync = $psIn.BeginInvoke($inCol)

    while (($inLine = [Console]::In.ReadLine()) -ne $null) {
        if ($outAsync.IsCompleted) { break }
        [void]$inCol.Add($inLine)
    }
} finally {
    if ($inCol) { try { $inCol.Complete() } catch {} }
    if ($psIn) {
        try { $psIn.Stop() } catch {}
        $psIn.Dispose()
    }
    if ($psOut) {
        try { $psOut.Stop() } catch {}
        $psOut.Dispose()
    }
    $pool.Dispose()
}

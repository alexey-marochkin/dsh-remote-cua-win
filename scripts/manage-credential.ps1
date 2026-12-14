[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Save', 'List', 'Test', 'Remove')]
    [string]$Action,

    [string]$Name = 'default',

    [string]$UserName = '',

    [string]$OutPath = '',

    [string]$TargetHost = '',

    [int]$Port = 5985,

    [switch]$UseSsl,

    [switch]$SkipCaCheck,

    [switch]$SkipCnCheck,

    [ValidateSet('Negotiate', 'Kerberos', 'Basic', 'Credssp', 'Default')]
    [string]$Auth = 'Negotiate',

    [switch]$PasswordFromStdin
)

$ErrorActionPreference = 'Stop'

if ($Name -notmatch '^[A-Za-z0-9_.-]{1,64}$') {
    throw "Invalid profile name '$Name'. Allowed characters: [A-Za-z0-9_.-]."
}

$credDir = if ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'DevOS\remote-cua\credentials'
} else {
    Join-Path $HOME '.devos\remote-cua\credentials'
}

$credPath = if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
    [IO.Path]::GetFullPath($OutPath)
} else {
    Join-Path $credDir ($Name + '.xml')
}

function Set-StrictOwnerFileAcl([string]$FilePath) {
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    $userSid = $me.User
    $sysSid = New-Object System.Security.Principal.SecurityIdentifier([Security.Principal.WellKnownSidType]::LocalSystemSid, $null)
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $full = [System.Security.AccessControl.FileSystemRights]::FullControl
    $allow = [System.Security.AccessControl.AccessControlType]::Allow
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($userSid, $full, $allow)))
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sysSid, $full, $allow)))
    Set-Acl -LiteralPath $FilePath -AclObject $acl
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

switch ($Action) {
    'Save' {
        $parent = Split-Path -Parent $credPath
        [void][IO.Directory]::CreateDirectory($parent)
        Set-StrictOwnerDirAcl $parent

        if ($PasswordFromStdin) {
            if ([string]::IsNullOrWhiteSpace($UserName)) {
                throw 'Parameter -UserName is required when -PasswordFromStdin is used.'
            }
            [Console]::InputEncoding = [System.Text.Encoding]::UTF8
            $plain = [Console]::In.ReadToEnd()
            if ($null -eq $plain) { $plain = '' }
            $plain = $plain.TrimEnd("`r", "`n")
            if ([string]::IsNullOrEmpty($plain)) {
                throw 'Password read from stdin is empty.'
            }
            $sec = ConvertTo-SecureString -String $plain -AsPlainText -Force
            $cred = New-Object System.Management.Automation.PSCredential($UserName, $sec)
            $plain = $null
        } else {
            $cred = if (-not [string]::IsNullOrWhiteSpace($UserName)) {
                Get-Credential -UserName $UserName -Message "Enter password for $UserName (encrypted via Windows DPAPI)"
            } else {
                Get-Credential -Message "Enter credentials for remote Windows host (encrypted via Windows DPAPI)"
            }
        }
        Export-Clixml -InputObject $cred -LiteralPath $credPath -Force
        Set-StrictOwnerFileAcl $credPath

        [ordered]@{
            ok = $true
            action = 'save'
            profile = $Name
            userName = $cred.UserName
            credentialPath = $credPath
        } | ConvertTo-Json -Depth 4
    }
    'List' {
        $items = @()
        if (Test-Path -LiteralPath $credDir) {
            $items = Get-ChildItem -LiteralPath $credDir -Filter '*.xml' -File | ForEach-Object {
                $loadedUser = $null
                try {
                    $c = Import-Clixml -LiteralPath $_.FullName
                    $loadedUser = $c.UserName
                } catch {}
                [ordered]@{
                    profile = [IO.Path]::GetFileNameWithoutExtension($_.Name)
                    userName = $loadedUser
                    credentialPath = $_.FullName
                    lastWriteTimeUtc = $_.LastWriteTimeUtc.ToString('o')
                }
            }
        }
        [ordered]@{
            ok = $true
            action = 'list'
            credentialsDir = $credDir
            profiles = @($items)
        } | ConvertTo-Json -Depth 5
    }
    'Remove' {
        if (Test-Path -LiteralPath $credPath) {
            Remove-Item -LiteralPath $credPath -Force
        }
        [ordered]@{
            ok = $true
            action = 'remove'
            profile = $Name
            credentialPath = $credPath
        } | ConvertTo-Json -Depth 4
    }
    'Test' {
        if ([string]::IsNullOrWhiteSpace($TargetHost)) {
            throw 'Parameter -TargetHost is required for Test action.'
        }
        $tunnelScript = Join-Path $PSScriptRoot 'winrm-pipe-tunnel.ps1'
        $psArgs = @(
            '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', $tunnelScript,
            '-Mode', 'Status',
            '-TargetHost', $TargetHost,
            '-Port', [string]$Port,
            '-Auth', $Auth
        )
        if ($UseSsl) { $psArgs += '-UseSsl' }
        if ($SkipCaCheck) { $psArgs += '-SkipCaCheck' }
        if ($SkipCnCheck) { $psArgs += '-SkipCnCheck' }
        if (Test-Path -LiteralPath $credPath) {
            $psArgs += @('-CredentialPath', $credPath)
        }
        $out = & powershell.exe @psArgs
        $out | Write-Output
    }
}

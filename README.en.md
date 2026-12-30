# @devos-dsh/dsh-remote-cua-win — Remote Windows Computer Use for DeepSeek Harness

Connects remote **Windows** desktops and servers (including **Windows Server 2019 / 2022 / 2025** and **Windows 10 / 11**, even inside disconnected RDP sessions **`WTSDisconnected`**) to your local **DeepSeek Harness (DSH)** without altering or breaking your local Computer Use setup.

Works as a **2-in-1** package:
1. **DSH Plugin** (installed from the [Developer OS catalog](https://devos.aicent.ru/dsh-plugins/dsh-remote-cua-win/) or npm) — configurable via DSH Settings UI with multi-host support (`additionalHosts`).
2. **Standalone MCP stdio server** (`npx -y @devos-dsh/dsh-remote-cua-win`) — ready to add manually under **Plugins → Connectors → Custom MCP Servers**, in `cordis.patch.yml`, or in any MCP-compatible host.

---

## Architecture

```text
Local Windows PC (DeepSeek Harness)
  └─ Plugin @devos-dsh/dsh-remote-cua-win (or manual MCP server in Connectors)
       └─ MCP stdio bridge (deny_until_granted consent policy + redacted audit log)
            └─ Full-duplex WinRM / PSRP tunnel (Kerberos SSO or DPAPI XML credentials)
                 └─ Remote Windows: \\.\pipe\devos-remote-cua-<owner SID>
                      └─ remote-cua-host.exe (inside interactive session SessionId > 0)
                           └─ portable Node.js 24 LTS -> dsh --profile cua-mcp (MIT)
                                └─ helperPath -> remote-cua-helper.exe (.NET Framework 4.8)
                                     ├─ PrintWindow(PW_RENDERFULLCONTENT = 2) + dual-pass check + DPI crop
                                     ├─ Persistent STA UI Automation dispatcher
                                     └─ Background PostMessage input without stealing system cursor
```

## OS Compatibility

| Component | Supported OS | Notes |
| --- | --- | --- |
| **Client (running DSH)** | **Windows 10 / 11 / Server 2019+** | Transport v1 (`WinRM / PSRP` + `DPAPI`) relies on Windows PowerShell WSMan & DPAPI. |
| **Remote target host** | **Windows 10 / 11 / Server 2019 / 2022 / 2025 (x64)** | Uses UI Automation, `PrintWindow(2)`, and `.NET Framework 4.8`. |
| **Linux client (0.3.0+, RAM sessions in 0.4.0)** | Python 3.10+, Node 22+, DSH with `createMcpToolDefinition` | Windows targets only. macOS clients are not supported. |

### Linux client setup

As the DSH service user, run these commands from the package directory. Kerberos builds on Debian/Ubuntu require `python3-venv`, `python3-dev`, `gcc`, `libc6-dev` and `libkrb5-dev` or compatible wheels.

```bash
v="$HOME/.local/share/dsh-remote-cua/venv"
python3 -m venv "$v"
"$v/bin/python" -m pip install -r scripts/requirements-linux.txt
"$v/bin/python" -m pip check
```

Alternatively set an absolute `REMOTE_CUA_PYTHON` in the DSH service environment. Three credential modes are supported on Linux:
- **Timed RAM session (`ram`, 0.4.0+)** — credentials are unlocked via the Web UI (mobile password manager autofill friendly), kept strictly in DSH process RAM with a timer (`15m`–`4h`), never written to disk, and wiped immediately (`Buffer.fill(0)` + active tunnel teardown) on expiration, manual close, or the first `401` authentication failure. Works over HTTP/5985 with mandatory PSRP message encryption (`Negotiate`/`Kerberos`/`NTLM`) and verified HTTPS/5986.
- **Kerberos SSO (empty)** — uses an active Kerberos ticket with mandatory message encryption.
- **Persistent DSH Credentials (`dsh:name`)** — requires verified HTTPS/5986.

No Basic, CredSSP, persistent HTTP passwords, or disabled certificate checks. Standalone Linux CLI supports `--auth Kerberos` without a profile. Linux tools register eagerly. WinRM identity must own the Windows CUA session and pipe. Allow two concurrent WinRM shells. Status can start the installed host task. Application grants require DSH approval. No general PowerShell shell is exposed.

---

## Step 1. One-Liner Installation on the Remote Windows Host

Sign in to the remote Windows host under the target user account (interactive session). Running PowerShell **as Administrator** inside that user's session is recommended so the Scheduled Task can register with `Highest` privileges (if non-elevated, the installer falls back to `Limited`).

```powershell
irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/install-host.ps1 | iex
```

The installer:
1. Creates `%LOCALAPPDATA%\DevOS\remote-cua` with strict NTFS ACLs (owner + `SYSTEM` only).
2. Downloads official portable **Node.js 24 LTS** (verified against `SHASUMS256.txt`) without modifying system `Node.js` or `PATH`.
3. Installs official MIT packages `@deepseek-ai/dsh@0.3.0-rc.1`, `@deepseek-ai/dsh-cua-mcp@0.3.0-rc.1`, and `@deepseek-ai/dsh-cua-windows@0.3.0-rc.1`.
4. Downloads `remote-cua-helper.exe` and `remote-cua-host.exe` from GitHub Releases (SHA-256 verified) or compiles them directly from C# sources with `.NET Framework 4.8 csc.exe` (automatic fallback or `-BuildFromSource`).
5. Configures the `cua-mcp` profile (`helperPath`), registers and starts Scheduled Task `DevOS-RemoteCua-SessionHost`, verifies the Named Pipe, and checks WinRM status.

Custom parameters example:

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/install-host.ps1))) `
  -InstallDir 'D:\Tools\remote-cua' `
  -BuildFromSource
```

---

## Step 2. WinRM & Client Credentials Setup

If WinRM is not enabled yet on the target Windows host, run as Administrator:

```powershell
Enable-PSRemoting -Force
```

In Active Directory domains with FQDN hostnames, **Kerberos/Negotiate SSO** works without saving any credential file. For workgroup machines or IP connections, either configure WinRM HTTPS (`-UseSsl`) or add the host to `TrustedHosts` on the client:

```powershell
Set-Item WSMan:\localhost\Client\TrustedHosts -Value '192.0.2.10' -Concatenate -Force
```

To save separate credentials encrypted with **Windows DPAPI** on the client:

```powershell
npx -y --package=@devos-dsh/dsh-remote-cua-win dsh-remote-cua-cred save --name prod01 --user DOMAIN\AdminUser
npx -y --package=@devos-dsh/dsh-remote-cua-win dsh-remote-cua-cred test --name prod01 --host win-srv-01.example.local
```

---

## Step 3. Connecting in DeepSeek Harness

### Option A: Install as a DSH Plugin (Recommended)
1. Add/use the Developer OS catalog in DSH: `https://devos.aicent.ru/dsh-plugins/index.json` (or install via `dsh plugin install @devos-dsh/dsh-remote-cua-win`).
2. Open **Settings → Connections → Remote Windows Control** (or the plugin card under **Plugins → Installed → `@devos-dsh/dsh-remote-cua-win`**) and add one or more Windows hosts (`host`, `serverName` 1–32 chars `[A-Za-z0-9_-]`, WinRM port/TLS/auth, and optional DPAPI `credentialPath`).
3. Directly in the UI you can test WinRM connectivity (**Test**), encrypt a new Windows DPAPI credential file, review or revoke app consent policies, and copy the remote host installer command.
4. Click **Save** and keep `toolLoading: eager` (default) for full compatibility with `antigravity-acp` (open a new chat so new/renamed MCP servers are picked up).

### Option B: Add Manually as a Custom MCP Server
Under **Plugins → Connectors → Custom MCP Servers → + Add MCP Server**:
- **Server name**: `win_srv01`
- **Transport**: `stdio`
- **Command**: `npx.cmd` (or `C:\Program Files\nodejs\node.exe` pointing to the installed `bin\dsh-remote-cua-mcp.mjs`)
- **Args**: `-y`, `--package=@devos-dsh/dsh-remote-cua-win`, `dsh-remote-cua-mcp`, `--host`, `win-srv-01.example.local`, `--server-name`, `win_srv01`, `--cred`, `%LOCALAPPDATA%\DevOS\remote-cua\credentials\prod01.xml`
- **Tool loading**: `eager`

---

## Offline Deployment (Air-Gapped Servers)

```powershell
# On a machine with internet access:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\host\build-offline-bundle.ps1

# Push over WinRM with SHA-256 verification:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\host\deploy-offline.ps1 `
  -TargetHost '10.20.30.40' `
  -ZipPath '.\host\dist\offline-bundle.zip' `
  -CredentialPath "$env:LOCALAPPDATA\DevOS\remote-cua\credentials\prod01.xml"
```

---

## Tools & Security Policy

Every connected host exposes 5 tools:
- `remote_cua_status` — WinRM, Named Pipe, `SessionId`, RDP state (`WTSActive` / `WTSDisconnected` / `Locked`), and consent policy snapshot.
- `remote_cua_access` — Manage per-application permissions (`list`, `allow_session`, `allow_always`, `deny_always`, `revoke`).
- `cua_get_api_reference` — Retrieve the remote `cua` API reference before the first `cua_run_code` call.
- `cua_run_code` — Execute TypeScript programs against the remote `cua` runtime.
- `cua_reset` — Reset the `cua_run_code` execution context and release any held keys/mouse buttons.

In `WTSDisconnected`, standard Win32/WPF/WinForms apps work normally via `PrintWindow(2)` and UI Automation; Chromium/Electron apps whose DirectComposition swapchain is suspended report `SWAPCHAIN_SUSPENDED` (use a browser CDP/Playwright workflow instead). Real lock screens (`Win+L`) report `SESSION_LOCKED`.

---

## Uninstall from Remote Windows

```powershell
irm https://raw.githubusercontent.com/alexey-marochkin/dsh-remote-cua-win/main/uninstall-host.ps1 | iex
```

// Транспорт WinRM/PSRP поверх Windows PowerShell 5.1 (WSManConnectionInfo + RunspacePool + Named Pipe).

import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const TUNNEL_SCRIPT_PATH = path.resolve(__dirname, '..', '..', 'scripts', 'winrm-pipe-tunnel.ps1');

export function resolvePowerShell51Path(env = process.env) {
  const sysRoot = env.SystemRoot || env.WINDIR || 'C:\\Windows';
  return path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * Удаляет переменные DSH_* и LIBRESANDBOX* из окружения дочернего процесса,
 * чтобы родительский профиль DSH не просочился в туннель.
 */
export function buildCleanChildEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => !/^DSH_/i.test(k) && !/^LIBRESANDBOX/i.test(k))
  );
}

/**
 * Формирует аргументы запуска `scripts/winrm-pipe-tunnel.ps1`.
 */
export function buildWinRmArgs(mode, targetConfig) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    TUNNEL_SCRIPT_PATH,
    '-Mode',
    mode,
    '-TargetHost',
    targetConfig.host,
    '-Port',
    String(targetConfig.port),
    '-Auth',
    targetConfig.auth,
    '-PipePrefix',
    targetConfig.pipePrefix,
    '-TaskName',
    targetConfig.taskName,
  ];

  if (targetConfig.useSsl) args.push('-UseSsl');
  if (targetConfig.skipCaCheck) args.push('-SkipCaCheck');
  if (targetConfig.skipCnCheck) args.push('-SkipCnCheck');
  if (targetConfig.credentialPath) args.push('-CredentialPath', targetConfig.credentialPath);

  return args;
}

/**
 * Создаёт транспортный адаптер WinRM для конкретного целевого Windows-хоста.
 */
export function createWinRmTransport(targetConfig) {
  const psExe = resolvePowerShell51Path();

  function assertConfigured() {
    if (/^(?:dsh:|ram$)/i.test(targetConfig.credentialPath) || targetConfig.auth === 'NTLM') {
      throw new Error('На Windows используйте DPAPI или SSO и штатный режим Negotiate вместо явного NTLM.');
    }
    if (!targetConfig.host) {
      throw new Error(
        `Не задан адрес удалённого Windows-хоста (serverName="${targetConfig.serverName}"). Укажите host в настройках плагина или через --host / REMOTE_CUA_HOST.`
      );
    }
    if (process.platform !== 'win32') {
      throw new Error(
        `WinRM/PSRP-туннель работает только на клиентской ОС Windows (текущая платформа: ${process.platform}).`
      );
    }
    if (!fs.existsSync(psExe)) {
      throw new Error(`Не найден Windows PowerShell 5.1: ${psExe}`);
    }
    if (!fs.existsSync(TUNNEL_SCRIPT_PATH)) {
      throw new Error(`Не найден скрипт туннеля: ${TUNNEL_SCRIPT_PATH}`);
    }
  }

  function queryStatus() {
    if (!targetConfig.host) {
      return Promise.resolve({
        ok: false,
        error: 'NOT_CONFIGURED',
        message: 'Не указан адрес удалённого Windows-хоста (host / --host / REMOTE_CUA_HOST).',
      });
    }
    try {
      assertConfigured();
    } catch (err) {
      return Promise.resolve({
        ok: false,
        error: 'WINRM_PRECHECK_FAILED',
        message: err.message,
      });
    }

    const args = buildWinRmArgs('Status', targetConfig);
    return new Promise((resolve) => {
      execFile(
        psExe,
        args,
        { env: buildCleanChildEnv(), timeout: 25000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            resolve({
              ok: false,
              error: 'WINRM_STATUS_FAILED',
              message: (stderr || err.message || '').trim(),
            });
            return;
          }
          try {
            resolve(JSON.parse(stdout.trim()));
          } catch {
            resolve({ ok: false, rawOutput: stdout.trim() });
          }
        }
      );
    });
  }

  function spawnMcpTunnel() {
    assertConfigured();
    const args = buildWinRmArgs('Mcp', targetConfig);
    return spawn(psExe, args, {
      env: buildCleanChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
  }

  return {
    kind: 'winrm',
    psExe,
    tunnelScriptPath: TUNNEL_SCRIPT_PATH,
    queryStatus,
    spawnMcpTunnel,
  };
}

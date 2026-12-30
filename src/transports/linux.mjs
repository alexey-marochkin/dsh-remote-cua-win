// Клиент WinRM для Linux: отдельное виртуальное окружение и закрытый stdin для настроек.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateLinuxTarget } from '../config.mjs';

const script = fileURLToPath(new URL('../../scripts/linux_psrp.py', import.meta.url));

// Путь задаёт администратор процесса, не параметры инструмента из чата.
export function resolvePython(env = process.env) {
  const file = env.REMOTE_CUA_PYTHON || path.join(homedir(), '.local/share/dsh-remote-cua/venv/bin/python');
  if (!path.isAbsolute(file)) throw new Error('REMOTE_CUA_PYTHON должен быть абсолютным путём.');
  return file;
}

// Передаём только необходимые системные настройки Kerberos и доверенных CA.
function pythonEnv(env) {
  const child = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
  for (const key of ['HOME', 'KRB5_CONFIG', 'KRB5CCNAME', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE']) {
    if (env[key]) child[key] = env[key];
  }
  return child;
}

export function createLinuxTransport(target, { getCredential, onAuthFailure, env = process.env, launch = spawn } = {}) {
  // Команда и сценарий фиксированы; конфигурация передаётся до первого кадра JSON-RPC.
  async function open(mode, signal) {
    validateLinuxTarget(target);
    const python = resolvePython(env);
    if (!existsSync(python) || !existsSync(script)) throw new Error('Установите Python-окружение pypsrp по инструкции плагина.');
    const { host, port, auth, pipePrefix, taskName, useSsl, credentialPath } = target;
    if (credentialPath && !getCredential) throw new Error('Для профиля DSH Credentials или сессии в ОЗУ запустите плагин в DSH.');
    const { username, password } = credentialPath ? await getCredential() : {};
    if (credentialPath && (!username || !password)) throw new Error('Реквизиты подключения не найдены.');
    signal?.throwIfAborted();
    const child = launch(python, ['-I', '-u', script], { cwd: path.dirname(script), env: pythonEnv(env), stdio: 'pipe' });
    child.stdin.on('error', () => { child.kill(); });
    child.stdin.write(JSON.stringify({ mode, host, port, auth, pipePrefix, taskName, useSsl, username, password }) + '\n');
    return child;
  }

  // Не возвращаем stderr интерпретатора или серверные трассировки в чат и журнал.
  async function queryStatus(signal) {
    let proc;
    try { proc = await open('status', signal); }
    catch (err) { return { ok: false, error: 'WINRM_PRECHECK_FAILED', message: err.message }; }
    return new Promise(resolve => {
      let text = '';
      const stop = () => { proc.kill('SIGKILL'); };
      const timer = setTimeout(stop, 25000);
      signal?.addEventListener('abort', stop, { once: true });
      const finish = (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed?.ok === 'boolean') {
            if (parsed.error === 'AUTH_FAILED') onAuthFailure?.();
            return resolve(parsed);
          }
        } catch { /* Нет валидного статуса — отдаём локальную диагностику. */ }
        if (code === 2 || proc.exitCode === 2) onAuthFailure?.();
        resolve({ ok: false, error: 'WINRM_STATUS_FAILED', message: 'Не получен статус WinRM. Проверьте pypsrp, Kerberos и подключение.' });
      };
      proc.once('error', () => finish(null));
      proc.once('close', finish);
      proc.stderr.resume();
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => { if (text.length + chunk.length > 65536) stop(); else text += chunk; });
      proc.stdin.end();
    });
  }

  async function spawnMcpTunnel(signal) {
    const child = await open('tunnel', signal);
    child.once('close', (code) => {
      if (code === 2) onAuthFailure?.();
    });
    return child;
  }

  return { queryStatus, spawnMcpTunnel };
}

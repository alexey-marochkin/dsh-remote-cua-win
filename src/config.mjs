// Нормализация конфигурации, путей хранения политик/аудита и CLI-аргументов для @devos-dsh/dsh-remote-cua-win.

import os from 'node:os';
import { isIP } from 'node:net';
import path from 'node:path';

export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
export const PIPE_PREFIX_PATTERN = /^[A-Za-z0-9_-]{1,48}$/;
export const SUPPORTED_TRANSPORTS = Object.freeze(['winrm']);
export const SUPPORTED_AUTH_MODES = Object.freeze(['Negotiate', 'Kerberos', 'Basic', 'Credssp', 'Default', 'NTLM']);
export const SUPPORTED_TOOL_LOADING = Object.freeze(['eager', 'on-demand']);

export const DEFAULT_SERVER_NAME = 'remote_cua';
export const DEFAULT_PIPE_PREFIX = 'devos-remote-cua';
export const DEFAULT_TASK_NAME = 'DevOS-RemoteCua-SessionHost';
export const DEFAULT_STARTUP_TIMEOUT_MS = 30000;
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 300000;
export const RAM_CREDENTIAL_MARKER = 'ram';

// На Linux не ослабляем TLS; для HTTP допускаем только Kerberos SSO или временную сессию в ОЗУ (ram) с шифрованием PSRP.
export function validateLinuxTarget(target) {
  const { host, port, auth, credentialPath, useSsl, skipCaCheck, skipCnCheck } = target;
  if (!host || (!isIP(host) && (host.length > 253 || host.split('.').some(s => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s))))) {
    throw new Error('Укажите DNS-имя или IP-адрес Windows-хоста без порта и пути.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный порт WinRM.');
  if (skipCaCheck || skipCnCheck) throw new Error('Linux: отключение проверки TLS не поддерживается.');
  if (!['Kerberos', 'Negotiate', 'NTLM'].includes(auth)) throw new Error('Linux: выберите Kerberos, Negotiate или NTLM.');
  const isRam = credentialPath === RAM_CREDENTIAL_MARKER;
  if (credentialPath && !isRam && !/^dsh:[A-Za-z0-9_.-]+$/.test(credentialPath)) {
    throw new Error('На Linux укажите ram (сессия в ОЗУ), профиль dsh:имя или пустое значение для Kerberos SSO.');
  }
  if (!credentialPath && auth !== 'Kerberos') {
    throw new Error('Выберите временную сессию в ОЗУ (ram), профиль DSH Credentials или Kerberos SSO.');
  }
  if (!useSsl && !isRam && (auth !== 'Kerberos' || credentialPath)) {
    throw new Error('WinRM HTTP разрешён только с Kerberos SSO или временной сессией в ОЗУ (ram) с шифрованием сообщений.');
  }
}

/**
 * Базовый каталог локальных данных плагина на клиентской машине Windows
 * (учётные данные DPAPI, политики согласия и журнал аудита).
 */
export function resolveDataRoot(env = process.env) {
  const localAppData = env.LOCALAPPDATA || env.LocalAppData;
  if (localAppData && String(localAppData).trim()) {
    return path.join(String(localAppData).trim(), 'DevOS', 'remote-cua');
  }
  return path.join(os.homedir(), '.devos', 'remote-cua');
}

/**
 * Раскрывает `~` и популярные переменные окружения Windows (`%LOCALAPPDATA%`, `%USERPROFILE%`, `%APPDATA%`) в пути.
 */
export function expandUserPath(rawPath, env = process.env) {
  const text = String(rawPath ?? '').trim();
  if (!text) return '';

  let expanded = text;
  if (expanded === '~' || expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = path.join(os.homedir(), expanded.slice(1));
  }

  expanded = expanded.replace(/%([A-Za-z0-9_]+)%/g, (match, varName) => {
    const found = Object.entries(env).find(([k]) => k.toLowerCase() === varName.toLowerCase());
    return found && found[1] ? String(found[1]) : match;
  });

  return expanded;
}

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  const norm = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(norm)) return true;
  if (['0', 'false', 'no', 'off'].includes(norm)) return false;
  return defaultValue;
}

function parsePositiveInt(value, defaultValue, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null || value === '') return defaultValue;
  const num = Number(value);
  if (!Number.isFinite(num)) return defaultValue;
  const rounded = Math.trunc(num);
  if (rounded < min || rounded > max) return defaultValue;
  return rounded;
}

/**
 * Проверяет корректность имени MCP-сервера по правилам @deepseek-ai/dsh-mcp-client.
 */
export function validateServerName(rawName, fallback = DEFAULT_SERVER_NAME) {
  const candidate = String(rawName ?? '').trim() || fallback;
  if (!SERVER_NAME_PATTERN.test(candidate)) {
    throw new Error(
      `Некорректное имя MCP-сервера "${candidate}": допустимы 1–32 символа [A-Za-z0-9_-].`
    );
  }
  return candidate;
}

/**
 * Собирает полную и валидированную конфигурацию подключения к одной удалённой Windows-машине.
 * Приоритет: явные поля `input` -> переменные окружения `REMOTE_CUA_*` -> значения по умолчанию.
 */
export function resolveTargetConfig(input = {}, env = process.env) {
  const dataRoot = resolveDataRoot(env);

  const rawHost = input.host ?? env.REMOTE_CUA_HOST ?? '';
  const host = String(rawHost).trim();

  const serverName = validateServerName(
    input.serverName ?? env.REMOTE_CUA_SERVER_NAME,
    DEFAULT_SERVER_NAME
  );

  const transport = String(input.transport ?? env.REMOTE_CUA_TRANSPORT ?? 'winrm').trim().toLowerCase();
  if (!transport) {
    throw new Error('Параметр transport не может быть пустым.');
  }

  const useSsl = parseBool(input.useSsl ?? env.REMOTE_CUA_USE_SSL, false);
  const skipCaCheck = parseBool(input.skipCaCheck ?? env.REMOTE_CUA_SKIP_CA_CHECK, false);
  const skipCnCheck = parseBool(input.skipCnCheck ?? env.REMOTE_CUA_SKIP_CN_CHECK, false);
  const port = parsePositiveInt(input.port ?? env.REMOTE_CUA_PORT, useSsl ? 5986 : 5985, 1, 65535);

  const rawAuth = String(input.auth ?? env.REMOTE_CUA_AUTH ?? 'Negotiate').trim();
  const matchedAuth = SUPPORTED_AUTH_MODES.find((m) => m.toLowerCase() === rawAuth.toLowerCase());
  if (!matchedAuth) {
    throw new Error(
      `Неподдерживаемый механизм аутентификации WinRM "${rawAuth}". Допустимые: ${SUPPORTED_AUTH_MODES.join(', ')}.`
    );
  }

  const rawCredential = String(input.credentialPath ?? env.REMOTE_CUA_CREDENTIAL_PATH ?? '').trim();
  const credentialPath = /^dsh:/i.test(rawCredential)
    ? rawCredential
    : (rawCredential.toLowerCase() === RAM_CREDENTIAL_MARKER ? RAM_CREDENTIAL_MARKER : expandUserPath(rawCredential, env));

  const pipePrefix = String(input.pipePrefix ?? env.REMOTE_CUA_PIPE_PREFIX ?? DEFAULT_PIPE_PREFIX).trim();
  if (!PIPE_PREFIX_PATTERN.test(pipePrefix)) {
    throw new Error(
      `Некорректный префикс Named Pipe "${pipePrefix}": допустимы 1–48 символов [A-Za-z0-9_-].`
    );
  }

  const taskName = String(input.taskName ?? env.REMOTE_CUA_TASK_NAME ?? DEFAULT_TASK_NAME).trim() || DEFAULT_TASK_NAME;

  const customPolicy = expandUserPath(input.policyPath ?? env.REMOTE_CUA_POLICY_PATH ?? '', env);
  const policyPath = customPolicy || path.join(dataRoot, 'policies', `${serverName}.json`);

  const customAudit = expandUserPath(input.auditLogPath ?? env.REMOTE_CUA_AUDIT_LOG_PATH ?? '', env);
  const auditLogPath = customAudit || path.join(dataRoot, 'logs', `${serverName}-audit.jsonl`);

  const startupTimeoutMs = parsePositiveInt(
    input.startupTimeoutMs ?? env.REMOTE_CUA_STARTUP_TIMEOUT_MS,
    DEFAULT_STARTUP_TIMEOUT_MS,
    1000,
    300000
  );
  const toolCallTimeoutMs = parsePositiveInt(
    input.toolCallTimeoutMs ?? env.REMOTE_CUA_TOOL_CALL_TIMEOUT_MS,
    DEFAULT_TOOL_CALL_TIMEOUT_MS,
    5000,
    900000
  );

  return {
    host,
    serverName,
    transport,
    port,
    useSsl,
    skipCaCheck,
    skipCnCheck,
    auth: matchedAuth,
    credentialPath,
    pipePrefix,
    taskName,
    policyPath,
    auditLogPath,
    startupTimeoutMs,
    toolCallTimeoutMs,
  };
}

/**
 * Разбирает аргументы командной строки `dsh-remote-cua-mcp`.
 */
export function parseCliArgs(argv = []) {
  const options = {};
  const flags = {
    help: false,
    version: false,
    selfTest: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const token = String(argv[i] ?? '');
    if (!token.startsWith('--')) continue;

    const eqIdx = token.indexOf('=');
    const key = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    const hasInlineVal = eqIdx >= 0;
    const inlineVal = hasInlineVal ? token.slice(eqIdx + 1) : undefined;

    const readNextValue = () => {
      if (hasInlineVal) return inlineVal;
      if (i + 1 < argv.length && !String(argv[i + 1]).startsWith('--')) {
        return String(argv[++i]);
      }
      return '';
    };

    switch (key) {
      case 'help':
      case 'h':
        flags.help = true;
        break;
      case 'version':
      case 'v':
        flags.version = true;
        break;
      case 'self-test':
        flags.selfTest = true;
        break;
      case 'host':
        options.host = readNextValue();
        break;
      case 'server-name':
        options.serverName = readNextValue();
        break;
      case 'transport':
        options.transport = readNextValue();
        break;
      case 'port':
        options.port = readNextValue();
        break;
      case 'ssl':
        options.useSsl = hasInlineVal ? parseBool(inlineVal, true) : true;
        break;
      case 'skip-ca-check':
        options.skipCaCheck = hasInlineVal ? parseBool(inlineVal, true) : true;
        break;
      case 'skip-cn-check':
        options.skipCnCheck = hasInlineVal ? parseBool(inlineVal, true) : true;
        break;
      case 'auth':
        options.auth = readNextValue();
        break;
      case 'cred':
      case 'credential':
      case 'credential-path':
        options.credentialPath = readNextValue();
        break;
      case 'pipe-prefix':
        options.pipePrefix = readNextValue();
        break;
      case 'task-name':
        options.taskName = readNextValue();
        break;
      case 'policy':
      case 'policy-path':
        options.policyPath = readNextValue();
        break;
      case 'audit-log':
      case 'audit-log-path':
        options.auditLogPath = readNextValue();
        break;
      case 'startup-timeout':
        options.startupTimeoutMs = readNextValue();
        break;
      case 'tool-timeout':
        options.toolCallTimeoutMs = readNextValue();
        break;
      default:
        throw new Error(`Неизвестный параметр командной строки: --${key}`);
    }
  }

  return { options, flags };
}

/**
 * Сериализует конфигурацию хоста в CLI-аргументы для запуска дочернего stdio-моста из DSH-плагина.
 */
export function buildCliArgsFromTarget(target) {
  const args = [
    '--host', target.host,
    '--server-name', target.serverName,
    '--transport', target.transport,
    '--port', String(target.port),
    '--auth', target.auth,
    '--pipe-prefix', target.pipePrefix,
    '--task-name', target.taskName,
    '--startup-timeout', String(target.startupTimeoutMs),
    '--tool-timeout', String(target.toolCallTimeoutMs),
  ];

  if (target.useSsl) args.push('--ssl');
  if (target.skipCaCheck) args.push('--skip-ca-check');
  if (target.skipCnCheck) args.push('--skip-cn-check');
  if (target.credentialPath) args.push('--cred', target.credentialPath);
  if (target.policyPath) args.push('--policy', target.policyPath);
  if (target.auditLogPath) args.push('--audit-log', target.auditLogPath);

  return args;
}

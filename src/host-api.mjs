// Хост-API и преобразование конфигурации для графических настроек @devos-dsh/dsh-remote-cua-win в DSH.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PIPE_PREFIX,
  DEFAULT_SERVER_NAME,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_TASK_NAME,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
  PIPE_PREFIX_PATTERN,
  RAM_CREDENTIAL_MARKER,
  SUPPORTED_AUTH_MODES,
  SUPPORTED_TOOL_LOADING,
  SUPPORTED_TRANSPORTS,
  expandUserPath,
  resolveDataRoot,
  resolveTargetConfig,
  validateLinuxTarget,
  validateServerName,
} from './config.mjs';
import {
  DEFAULT_RAM_TTL_MINUTES,
  MAX_RAM_TTL_MINUTES,
  MIN_RAM_TTL_MINUTES,
  clearRamCredential,
  getRamCredentialState,
  linuxCredentialState,
  openRamCredential,
  readLinuxCredential,
  saveLinuxCredential,
  syncRamCredentialsWithTargets,
} from './linux-credentials.mjs';
import { readPackageVersion } from './mcp-bridge.mjs';
import { createPolicyManager } from './policy.mjs';
import { createTransport } from './transports/index.mjs';
import { buildCleanChildEnv, resolvePowerShell51Path } from './transports/winrm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANAGE_CRED_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'manage-credential.ps1');

export const HOST_API_ROUTE = '/api/remote-cua-win';
export const CREDENTIAL_PROFILE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const ALLOWED_UI_POLICY_ACTIONS = new Set(['list', 'allow_always', 'deny_always', 'revoke']);

export class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function normalizeHostEntryForUi(rawEntry = {}, env = process.env, fallbackServerName = DEFAULT_SERVER_NAME, platform = process.platform) {
  const useSsl = Boolean(rawEntry?.useSsl ?? false);
  const rawPort = Number(rawEntry?.port);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535
    ? rawPort
    : (useSsl ? 5986 : 5985);

  const serverName = String(rawEntry?.serverName ?? fallbackServerName).trim() || fallbackServerName;
  const host = String(rawEntry?.host ?? '').trim();
  const transport = String(rawEntry?.transport ?? 'winrm').trim().toLowerCase() || 'winrm';
  const authRaw = String(rawEntry?.auth ?? 'Negotiate').trim();
  const auth = SUPPORTED_AUTH_MODES.find((m) => m.toLowerCase() === authRaw.toLowerCase()) || 'Negotiate';
  const credentialPath = String(rawEntry?.credentialPath ?? '').trim();
  const pipePrefix = String(rawEntry?.pipePrefix ?? DEFAULT_PIPE_PREFIX).trim() || DEFAULT_PIPE_PREFIX;
  const taskName = String(rawEntry?.taskName ?? DEFAULT_TASK_NAME).trim() || DEFAULT_TASK_NAME;
  const policyPath = String(rawEntry?.policyPath ?? '').trim();
  const auditLogPath = String(rawEntry?.auditLogPath ?? '').trim();

  let resolvedPolicyPath = '';
  let resolvedAuditLogPath = '';
  try {
    const resolved = resolveTargetConfig({
      host,
      serverName,
      transport,
      port,
      useSsl,
      skipCaCheck: Boolean(rawEntry?.skipCaCheck ?? false),
      skipCnCheck: Boolean(rawEntry?.skipCnCheck ?? false),
      auth,
      credentialPath,
      pipePrefix,
      taskName,
      policyPath,
      auditLogPath,
    }, env);
    resolvedPolicyPath = resolved.policyPath;
    resolvedAuditLogPath = resolved.auditLogPath;
  } catch {
    const dataRoot = resolveDataRoot(env);
    resolvedPolicyPath = expandUserPath(policyPath, env) || path.join(dataRoot, 'policies', `${serverName}.json`);
    resolvedAuditLogPath = expandUserPath(auditLogPath, env) || path.join(dataRoot, 'logs', `${serverName}-audit.jsonl`);
  }

  let credentialExists = false;
  if (platform === 'win32' && credentialPath && !/^dsh:/i.test(credentialPath)) {
    try {
      credentialExists = fs.existsSync(expandUserPath(credentialPath, env));
    } catch {
      credentialExists = false;
    }
  }

  return {
    host,
    serverName,
    transport,
    port,
    useSsl,
    skipCaCheck: Boolean(rawEntry?.skipCaCheck ?? false),
    skipCnCheck: Boolean(rawEntry?.skipCnCheck ?? false),
    auth,
    credentialPath,
    pipePrefix,
    taskName,
    policyPath,
    auditLogPath,
    resolvedPolicyPath,
    resolvedAuditLogPath,
    credentialExists,
  };
}

/**
 * Преобразует плоскую конфигурацию плагина (Config) в состояние для UI.
 */
export function configToUiState(rawConfig = {}, env = process.env, platform = process.platform) {
  const hosts = [];
  if (rawConfig && String(rawConfig.host ?? '').trim()) {
    hosts.push(normalizeHostEntryForUi(rawConfig, env, DEFAULT_SERVER_NAME, platform));
  }
  if (Array.isArray(rawConfig?.additionalHosts)) {
    rawConfig.additionalHosts.forEach((extra, idx) => {
      if (extra && (String(extra.host ?? '').trim() || String(extra.serverName ?? '').trim())) {
        hosts.push(normalizeHostEntryForUi(extra, env, `remote_cua_${idx + 2}`, platform));
      }
    });
  }

  const toolLoading = SUPPORTED_TOOL_LOADING.includes(rawConfig?.toolLoading)
    ? rawConfig.toolLoading
    : 'eager';
  const startupRaw = Number(rawConfig?.startupTimeoutMs);
  const startupTimeoutMs = Number.isFinite(startupRaw) && startupRaw >= 1000 && startupRaw <= 300000
    ? Math.trunc(startupRaw)
    : DEFAULT_STARTUP_TIMEOUT_MS;
  const toolCallRaw = Number(rawConfig?.toolCallTimeoutMs);
  const toolCallTimeoutMs = Number.isFinite(toolCallRaw) && toolCallRaw >= 5000 && toolCallRaw <= 900000
    ? Math.trunc(toolCallRaw)
    : DEFAULT_TOOL_CALL_TIMEOUT_MS;

  return {
    hosts,
    global: {
      toolLoading,
      startupTimeoutMs,
      toolCallTimeoutMs,
      failOnStartupError: Boolean(rawConfig?.failOnStartupError ?? false),
    },
  };
}

function validateAndBuildHostEntry(raw = {}, index = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(`Запись хоста #${index + 1} должна быть объектом.`, 400);
  }
  const host = String(raw.host ?? '').trim();
  if (!host) {
    throw new ApiError(`Укажите адрес хоста (host) для записи #${index + 1}.`, 400);
  }

  let serverName;
  try {
    serverName = validateServerName(raw.serverName, index === 0 ? DEFAULT_SERVER_NAME : `remote_cua_${index + 1}`);
  } catch (err) {
    throw new ApiError(err.message, 400);
  }

  const transport = String(raw.transport ?? 'winrm').trim().toLowerCase();
  if (!SUPPORTED_TRANSPORTS.includes(transport)) {
    throw new ApiError(
      `Неподдерживаемый транспорт "${transport}" для хоста "${serverName}". Допустимые: ${SUPPORTED_TRANSPORTS.join(', ')}.`,
      400
    );
  }

  const useSsl = Boolean(raw.useSsl ?? false);
  const portNum = raw.port === undefined || raw.port === null || raw.port === ''
    ? (useSsl ? 5986 : 5985)
    : Number(raw.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new ApiError(`Некорректный порт WinRM "${raw.port}" для хоста "${serverName}" (допустимо 1–65535).`, 400);
  }

  const rawAuth = String(raw.auth ?? 'Negotiate').trim();
  const auth = SUPPORTED_AUTH_MODES.find((m) => m.toLowerCase() === rawAuth.toLowerCase());
  if (!auth) {
    throw new ApiError(
      `Неподдерживаемый режим аутентификации "${rawAuth}" для хоста "${serverName}".`,
      400
    );
  }

  const pipePrefix = String(raw.pipePrefix ?? DEFAULT_PIPE_PREFIX).trim() || DEFAULT_PIPE_PREFIX;
  if (!PIPE_PREFIX_PATTERN.test(pipePrefix)) {
    throw new ApiError(
      `Некорректный префикс Named Pipe "${pipePrefix}" для хоста "${serverName}": допустимы 1–48 символов [A-Za-z0-9_-].`,
      400
    );
  }

  const taskName = String(raw.taskName ?? DEFAULT_TASK_NAME).trim() || DEFAULT_TASK_NAME;

  return {
    host,
    serverName,
    transport,
    port: portNum,
    useSsl,
    skipCaCheck: Boolean(raw.skipCaCheck ?? false),
    skipCnCheck: Boolean(raw.skipCnCheck ?? false),
    auth,
    credentialPath: String(raw.credentialPath ?? '').trim(),
    pipePrefix,
    taskName,
    policyPath: String(raw.policyPath ?? '').trim(),
    auditLogPath: String(raw.auditLogPath ?? '').trim(),
  };
}

/**
 * Преобразует и валидирует UI-модель обратно в плоский объект конфигурации DSH-плагина.
 */
export function uiStateToConfig(payload = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError('Некорректный формат конфигурации.', 400);
  }
  if (!Array.isArray(payload.hosts)) {
    throw new ApiError('Поле hosts должно быть массивом.', 400);
  }

  const globalIn = payload.global && typeof payload.global === 'object' ? payload.global : {};
  const toolLoading = String(globalIn.toolLoading ?? 'eager').trim();
  if (!SUPPORTED_TOOL_LOADING.includes(toolLoading)) {
    throw new ApiError(`Неподдерживаемый режим загрузки инструментов "${toolLoading}".`, 400);
  }

  const startupTimeoutMs = globalIn.startupTimeoutMs === undefined
    ? DEFAULT_STARTUP_TIMEOUT_MS
    : Number(globalIn.startupTimeoutMs);
  if (!Number.isInteger(startupTimeoutMs) || startupTimeoutMs < 1000 || startupTimeoutMs > 300000) {
    throw new ApiError('Таймаут запуска должен быть целым числом от 1000 до 300000 мс.', 400);
  }

  const toolCallTimeoutMs = globalIn.toolCallTimeoutMs === undefined
    ? DEFAULT_TOOL_CALL_TIMEOUT_MS
    : Number(globalIn.toolCallTimeoutMs);
  if (!Number.isInteger(toolCallTimeoutMs) || toolCallTimeoutMs < 5000 || toolCallTimeoutMs > 900000) {
    throw new ApiError('Таймаут вызова инструмента должен быть целым числом от 5000 до 900000 мс.', 400);
  }

  const failOnStartupError = Boolean(globalIn.failOnStartupError ?? false);

  const hosts = payload.hosts.map((entry, idx) => validateAndBuildHostEntry(entry, idx));
  const seenNames = new Set();
  for (const item of hosts) {
    if (seenNames.has(item.serverName)) {
      throw new ApiError(
        `Дублируется serverName "${item.serverName}". У каждого удалённого хоста должно быть уникальное имя.`,
        400
      );
    }
    seenNames.add(item.serverName);
  }

  const globalFields = {
    toolLoading,
    startupTimeoutMs,
    toolCallTimeoutMs,
    failOnStartupError,
  };

  if (hosts.length === 0) {
    return {
      host: '',
      serverName: DEFAULT_SERVER_NAME,
      transport: 'winrm',
      port: 5985,
      useSsl: false,
      skipCaCheck: false,
      skipCnCheck: false,
      auth: 'Negotiate',
      credentialPath: '',
      pipePrefix: DEFAULT_PIPE_PREFIX,
      taskName: DEFAULT_TASK_NAME,
      policyPath: '',
      auditLogPath: '',
      additionalHosts: [],
      ...globalFields,
    };
  }

  const [primary, ...additionalHosts] = hosts;
  return {
    ...primary,
    additionalHosts,
    ...globalFields,
  };
}

/**
 * Быстро перечисляет сохранённые DPAPI-файлы в стандартном каталоге без запуска PowerShell.
 */
export function listSavedCredentialFiles(env = process.env) {
  const credDir = path.join(resolveDataRoot(env), 'credentials');
  try {
    if (!fs.existsSync(credDir)) return [];
    return fs.readdirSync(credDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.xml'))
      .map((entry) => {
        const fullPath = path.join(credDir, entry.name);
        let updatedAt = '';
        try {
          updatedAt = fs.statSync(fullPath).mtime.toISOString();
        } catch {
          updatedAt = '';
        }
        return {
          profile: entry.name.replace(/\.xml$/i, ''),
          credentialPath: fullPath,
          updatedAt,
        };
      })
      .sort((a, b) => a.profile.localeCompare(b.profile));
  } catch {
    return [];
  }
}

/**
 * Находит собственную запись плагина в configEditor.entries().
 */
export function findOwnConfigEntry(ctx, configEditor) {
  if (!configEditor || typeof configEditor.entries !== 'function') return undefined;
  const entries = configEditor.entries();
  if (!Array.isArray(entries)) return undefined;

  return (
    entries.find((entry) => entry && ctx?.fiber && (entry.fiber === ctx.fiber || entry.fiber?.ctx === ctx))
    || entries.find((entry) => entry?.options?.name === '@devos-dsh/dsh-remote-cua-win')
    || entries.find((entry) => entry?.options?.id === 'remote-cua-win')
  );
}

/**
 * Шифрует и сохраняет DPAPI-учётные данные через PowerShell 5.1 без передачи пароля в аргументах CLI.
 */
export function saveDpapiCredential({ profileName, userName, password }, env = process.env) {
  if (process.platform !== 'win32') {
    throw new ApiError('Создание DPAPI-учётных данных поддерживается только на Windows.', 400);
  }
  const cleanProfile = String(profileName ?? '').trim();
  if (!CREDENTIAL_PROFILE_PATTERN.test(cleanProfile)) {
    throw new ApiError(
      'Некорректное имя профиля учётных данных: допустимы 1–64 символа [A-Za-z0-9_.-].',
      400
    );
  }
  const cleanUser = String(userName ?? '').trim();
  if (!cleanUser) {
    throw new ApiError('Укажите имя пользователя (например DOMAIN\\user или .\\Admin).', 400);
  }
  const cleanPassword = String(password ?? '');
  if (!cleanPassword.trim()) {
    throw new ApiError('Пароль не может быть пустым.', 400);
  }

  const psExe = resolvePowerShell51Path(env);
  if (!fs.existsSync(psExe)) {
    throw new ApiError(`Не найден Windows PowerShell 5.1: ${psExe}`, 500);
  }
  if (!fs.existsSync(MANAGE_CRED_SCRIPT)) {
    throw new ApiError(`Не найден скрипт управления учётными данными: ${MANAGE_CRED_SCRIPT}`, 500);
  }

  const psArgs = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy', 'Bypass',
    '-File', MANAGE_CRED_SCRIPT,
    '-Action', 'Save',
    '-Name', cleanProfile,
    '-UserName', cleanUser,
    '-PasswordFromStdin',
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(psExe, psArgs, {
      env: buildCleanChildEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch {}
      reject(new ApiError('Превышен таймаут сохранения учётных данных DPAPI.', 504));
    }, 20000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ApiError(`Не удалось запустить PowerShell: ${err.message}`, 500));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const msg = stderr.trim() || `PowerShell завершился с кодом ${code}.`;
        reject(new ApiError(msg, 500));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        resolve({
          profile: parsed.profile || cleanProfile,
          userName: parsed.userName || cleanUser,
          credentialPath: parsed.credentialPath,
        });
      } catch {
        reject(new ApiError('Не удалось разобрать ответ PowerShell после сохранения DPAPI-файла.', 500));
      }
    });

    child.stdin.write(`${cleanPassword}\n`, 'utf8');
    child.stdin.end();
  });
}

function resolveCurrentRawConfig(ctx, currentConfig, configEditor, entry) {
  if (configEditor && entry && typeof configEditor.configuration === 'function') {
    const rows = configEditor.configuration();
    const matched = Array.isArray(rows)
      ? rows.find((item) => item?.entry?.id === entry.id || item?.entry === entry)
      : undefined;
    if (matched?.entry?.options?.config && typeof matched.entry.options.config === 'object') {
      return matched.entry.options.config;
    }
  }
  if (entry?.options?.config && typeof entry.options.config === 'object') {
    return entry.options.config;
  }
  return currentConfig ?? {};
}

// На Linux не перечисляем XML-файлы даже при наличии перенесённой конфигурации Windows.
async function buildStatePayload(ctx, currentConfig, env, platform) {
  const configEditor = typeof ctx?.get === 'function' ? ctx.get('configEditor') : undefined;
  const entry = findOwnConfigEntry(ctx, configEditor);
  const rawConfig = resolveCurrentRawConfig(ctx, currentConfig, configEditor, entry);
  const uiConfig = configToUiState(rawConfig, env, platform);
  const credentialState = platform === 'linux'
    ? await linuxCredentialState(ctx)
    : { credentials: listSavedCredentialFiles(env), canSaveCredential: platform === 'win32' };

  const policies = {};
  const ramSessions = {};
  for (const hostEntry of uiConfig.hosts) {
    if (platform === 'linux') {
      if (hostEntry.credentialPath === RAM_CREDENTIAL_MARKER) {
        const ramState = getRamCredentialState(hostEntry);
        ramSessions[hostEntry.serverName] = ramState;
        hostEntry.credentialExists = Boolean(ramState?.active);
      } else {
        hostEntry.credentialExists = credentialState.credentials.some((c) => c.credentialPath === hostEntry.credentialPath);
      }
    }
    try {
      const pm = createPolicyManager({
        policyPath: hostEntry.resolvedPolicyPath,
        auditLogPath: hostEntry.resolvedAuditLogPath,
      });
      policies[hostEntry.serverName] = pm.getSnapshot();
    } catch {
      policies[hostEntry.serverName] = {
        defaultDecision: 'deny_until_granted',
        sessionAllowed: [],
        alwaysAllowed: [],
        alwaysDenied: [],
      };
    }
  }

  const dataRoot = resolveDataRoot(env);
  return {
    ok: true,
    config: uiConfig,
    policies,
    ...(platform === 'linux' ? { ramSessions } : {}),
    ...credentialState,
    canEdit: Boolean(configEditor && entry && typeof configEditor.editRow === 'function'),
    platform,
    version: readPackageVersion(),
    dataRoot,
    credentialsDir: platform === 'linux' ? '' : path.join(dataRoot, 'credentials'),
  };
}

/**
 * Создаёт Fetch-обработчик для маршрута `/api/remote-cua-win`.
 */
export function createHostApiHandler(ctx, currentConfig = {}, deps = {}) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const transportFactory = deps.createTransport ?? createTransport;
  const saveCredentialImpl = deps.saveCredentialFn ?? ((input) => saveDpapiCredential(input, env));

  // Не допускаем ссылку DSH в Windows-транспорт или небезопасную цель в Linux-транспорт.
  const connectionTarget = (entry) => {
    try {
      // Не раскрываем переменные окружения вместо имени профиля DSH.
      if (platform === 'linux') validateLinuxTarget(entry);
      const target = resolveTargetConfig(entry, env);
      if (platform !== 'linux' && (/^(?:dsh:|ram$)/i.test(target.credentialPath) || target.auth.toLowerCase() === 'ntlm')) {
        throw new Error('Профили dsh:, режим ram и явный режим NTLM поддерживаются только на Linux.');
      }
      return target;
    } catch (err) {
      throw new ApiError(err.message);
    }
  };

  let mutationTail = Promise.resolve();
  const serialized = (task) => {
    const next = mutationTail.then(task, task);
    mutationTail = next.catch(() => {});
    return next;
  };

  return async function handleRequest(request) {
    try {
      const contentType = request.headers.get('content-type') ?? '';
      if (!/^application\/json(?:;|$)/i.test(contentType) || request.headers.get('sec-fetch-site') === 'cross-site') {
        throw new ApiError('Недопустимый источник или тип содержимого запроса.', 403);
      }

      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ApiError('Ожидалось JSON-тело запроса в виде объекта.', 400);
      }

      const action = typeof body.action === 'string' ? body.action : '';
      switch (action) {
        case 'state':
          return jsonResponse(await buildStatePayload(ctx, currentConfig, env, platform));

        case 'saveConfig':
          return jsonResponse(await serialized(async () => {
            const nextConfig = uiStateToConfig(body);
            const configEditor = typeof ctx?.get === 'function' ? ctx.get('configEditor') : undefined;
            const entry = findOwnConfigEntry(ctx, configEditor);
            if (!configEditor || !entry || typeof configEditor.editRow !== 'function') {
              throw new ApiError(
                'Редактор конфигурации профиля (configEditor) недоступен для текущей записи плагина.',
                409
              );
            }
            const nextTargets = [];
            if (nextConfig.host) {
              for (const host of [nextConfig, ...nextConfig.additionalHosts]) {
                const target = connectionTarget(host);
                nextTargets.push(target);
                if (platform === 'linux' && target.credentialPath && target.credentialPath !== RAM_CREDENTIAL_MARKER) {
                  try {
                    await readLinuxCredential(ctx, target);
                  } catch (err) {
                    throw new ApiError(err.message);
                  }
                }
              }
            }
            if (platform === 'linux') {
              syncRamCredentialsWithTargets(nextTargets);
            }
            await configEditor.editRow(entry, () => nextConfig);
            const nextUi = configToUiState(nextConfig, env, platform);
            const ramSessions = {};
            if (platform === 'linux') {
              for (const hostEntry of nextUi.hosts) {
                if (hostEntry.credentialPath === RAM_CREDENTIAL_MARKER) {
                  const ramState = getRamCredentialState(hostEntry);
                  ramSessions[hostEntry.serverName] = ramState;
                  hostEntry.credentialExists = Boolean(ramState?.active);
                }
              }
            }
            return {
              ok: true,
              config: nextUi,
              ...(platform === 'linux' ? { ramSessions } : {}),
            };
          }));

        case 'testHost': {
          const validated = validateAndBuildHostEntry(body.hostConfig, 0);
          const target = connectionTarget(validated);
          const isLinuxRam = platform === 'linux' && target.credentialPath === RAM_CREDENTIAL_MARKER;
          const transport = platform === 'linux'
            ? transportFactory(target, {
                getCredential: () => readLinuxCredential(ctx, target),
                onAuthFailure: isLinuxRam ? () => clearRamCredential(target.serverName, 'auth_failed') : undefined,
              })
            : transportFactory(target);
          const status = await transport.queryStatus(request.signal);
          return jsonResponse({
            ok: true,
            status,
            ...(isLinuxRam ? { ramSession: getRamCredentialState(target) } : {}),
          });
        }

        case 'openRamSession':
          return jsonResponse(await serialized(async () => {
            if (platform !== 'linux') {
              throw new ApiError('Временная сессия в ОЗУ поддерживается только на Linux.', 400);
            }
            const validated = validateAndBuildHostEntry(body.hostConfig, 0);
            const target = connectionTarget(validated);
            if (target.credentialPath !== RAM_CREDENTIAL_MARKER) {
              throw new ApiError('Выберите режим временной сессии в ОЗУ (ram) для этого хоста.', 400);
            }
            const username = typeof body.userName === 'string' ? body.userName.trim() : '';
            const rawPassword = typeof body.password === 'string' ? body.password : '';
            const ttlMinutes = Number(body.ttlMinutes ?? DEFAULT_RAM_TTL_MINUTES);
            if (!username || !rawPassword.trim()) {
              throw new ApiError('Укажите пользователя и непустой пароль.', 400);
            }
            if (!Number.isInteger(ttlMinutes) || ttlMinutes < MIN_RAM_TTL_MINUTES || ttlMinutes > MAX_RAM_TTL_MINUTES) {
              throw new ApiError(`Срок временной сессии должен быть целым числом от ${MIN_RAM_TTL_MINUTES} до ${MAX_RAM_TTL_MINUTES} минут.`, 400);
            }

            clearRamCredential(target.serverName, 'manual');
            const tempBuf = Buffer.from(rawPassword, 'utf8');
            try {
              const probeTransport = transportFactory(target, {
                getCredential: async () => ({ username, password: tempBuf.toString('utf8') }),
              });
              const status = await probeTransport.queryStatus(request.signal);
              if (status?.ok !== true) {
                if (status?.error === 'AUTH_FAILED') {
                  clearRamCredential(target.serverName, 'auth_failed');
                }
                return {
                  ok: true,
                  activated: false,
                  status,
                  ramSession: getRamCredentialState(target),
                };
              }
              const ramSession = openRamCredential(target, {
                userName: username,
                password: tempBuf.toString('utf8'),
                ttlMinutes,
              });
              return {
                ok: true,
                activated: true,
                status,
                ramSession,
              };
            } finally {
              tempBuf.fill(0);
            }
          }));

        case 'closeRamSession':
          return jsonResponse(await serialized(async () => {
            if (platform !== 'linux') {
              throw new ApiError('Временная сессия в ОЗУ поддерживается только на Linux.', 400);
            }
            let serverName;
            try {
              serverName = validateServerName(body.serverName ?? body.hostConfig?.serverName, DEFAULT_SERVER_NAME);
            } catch (err) {
              throw new ApiError(err.message, 400);
            }
            clearRamCredential(serverName, 'manual');
            return {
              ok: true,
              ramSession: { active: false, lastReason: 'manual', closedAt: Date.now() },
            };
          }));

        case 'saveCredential':
          return jsonResponse(await serialized(async () => {
            if (platform === 'linux') {
              const target = validateAndBuildHostEntry(body.hostConfig);
              try {
                const saved = await saveLinuxCredential(ctx, target, body);
                return { ok: true, ...saved };
              } catch (err) {
                throw new ApiError(err.message);
              }
            }
            const saved = await saveCredentialImpl({
              profileName: body.profileName,
              userName: body.userName,
              password: body.password,
            });
            return {
              ok: true,
              ...saved,
            };
          }));

        case 'policyAction':
          return jsonResponse(await serialized(async () => {
            const policyAction = String(body.policyAction ?? '').trim();
            if (!ALLOWED_UI_POLICY_ACTIONS.has(policyAction)) {
              throw new ApiError(
                `Недопустимое действие политики "${policyAction}". Допустимые: ${[...ALLOWED_UI_POLICY_ACTIONS].join(', ')}.`,
                400
              );
            }
            const validated = validateAndBuildHostEntry(body.hostConfig, 0);
            let target;
            try {
              target = resolveTargetConfig(validated, env);
            } catch (err) {
              throw new ApiError(err.message, 400);
            }
            const pm = createPolicyManager({
              policyPath: target.policyPath,
              auditLogPath: target.auditLogPath,
            });
            const res = pm.applyAction(policyAction, body.appName);
            if (!res.ok) {
              throw new ApiError(res.error || 'Не удалось обновить политику согласия.', 400);
            }
            return {
              ok: true,
              policy: {
                defaultDecision: res.defaultDecision,
                sessionAllowed: res.sessionAllowed,
                alwaysAllowed: res.alwaysAllowed,
                alwaysDenied: res.alwaysDenied,
              },
            };
          }));

        default:
          throw new ApiError(`Неизвестное действие "${action}".`, 400);
      }
    } catch (err) {
      if (request?.signal?.aborted) {
        return new Response(null, { status: 499 });
      }
      const status = err instanceof ApiError ? err.status : 500;
      return jsonResponse(
        {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
        status
      );
    }
  };
}

/**
 * Регистрирует маршрут хост-API в сервисе connection DSH (безопасно пропускается в mock-тестах).
 */
export function registerHostApi(ctx, currentConfig = {}, deps = {}) {
  if (!ctx || typeof ctx.inject !== 'function') return undefined;
  return ctx.inject(['connection'], (scope) => {
    const handler = createHostApiHandler(ctx, currentConfig, deps);
    scope.effect(
      () => scope.connection.fetch.register({
        path: HOST_API_ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: handler,
      }),
      'remote-cua-win: host api'
    );
  });
}

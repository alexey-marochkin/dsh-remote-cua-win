// Cordis-плагин DSH для подключения одного или нескольких удалённых Windows-хостов к DeepSeek Harness.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import {
  buildCliArgsFromTarget,
  DEFAULT_PIPE_PREFIX,
  DEFAULT_SERVER_NAME,
  DEFAULT_STARTUP_TIMEOUT_MS,
  DEFAULT_TASK_NAME,
  DEFAULT_TOOL_CALL_TIMEOUT_MS,
  resolveTargetConfig,
  SUPPORTED_AUTH_MODES,
  SUPPORTED_TOOL_LOADING,
  SUPPORTED_TRANSPORTS,
} from './config.mjs';
import { registerHostApi } from './host-api.mjs';
import { readPackageVersion } from './mcp-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MCP_CLI_ENTRY = path.resolve(__dirname, '..', 'bin', 'dsh-remote-cua-mcp.mjs');

export const name = 'remote-cua-win';
export const inject = ['tools'];

function createHostEntrySchema(defaults = {}) {
  return {
    host: z.string().default('').description('Адрес удалённого Windows-хоста (IP или FQDN). Оставьте пустым до настройки.'),
    serverName: z.string().default(defaults.serverName ?? DEFAULT_SERVER_NAME).description('Имя MCP-сервера в DSH (1–32 символа A-Za-z0-9_-; инструменты: mcp__<serverName>__*)'),
    transport: z.union(SUPPORTED_TRANSPORTS.map((v) => z.const(v))).default('winrm').description('Транспорт подключения (в v1 поддерживается WinRM/PSRP)'),
    port: z.number().min(1).max(65535).default(5985).description('Порт WinRM (обычно 5985 для HTTP или 5986 для HTTPS)'),
    useSsl: z.boolean().default(false).description('Использовать WinRM over HTTPS (TLS)'),
    skipCaCheck: z.boolean().default(false).description('Пропустить проверку CA сертификата при самоподписанном WinRM HTTPS'),
    skipCnCheck: z.boolean().default(false).description('Пропустить проверку CN имени сертификата при WinRM HTTPS'),
    auth: z.union(SUPPORTED_AUTH_MODES.map((v) => z.const(v))).default('Negotiate').description('Механизм аутентификации WinRM'),
    credentialPath: z.string().default('').description('Windows: XML DPAPI. Linux: ram (временная сессия в ОЗУ), dsh:профиль (HTTPS) или пусто для Kerberos SSO.'),
    pipePrefix: z.string().default(DEFAULT_PIPE_PREFIX).description('Префикс Named Pipe на удалённом хосте'),
    taskName: z.string().default(DEFAULT_TASK_NAME).description('Имя задачи Планировщика Windows на удалённом хосте'),
    policyPath: z.string().default('').description('Путь к JSON-файлу политики согласия (пусто = %LOCALAPPDATA%\\DevOS\\remote-cua\\policies\\<serverName>.json)'),
    auditLogPath: z.string().default('').description('Путь к JSONL-журналу аудита (пусто = %LOCALAPPDATA%\\DevOS\\remote-cua\\logs\\<serverName>-audit.jsonl)'),
  };
}

const AdditionalHostSchema = z.object(createHostEntrySchema({ serverName: 'remote_cua_2' }));

export const Config = z.object({
  ...createHostEntrySchema(),
  additionalHosts: z.array(AdditionalHostSchema).default([]).description('Дополнительные удалённые Windows-хосты (у каждого должно быть уникальное serverName)'),
  toolLoading: z.union(SUPPORTED_TOOL_LOADING.map((v) => z.const(v))).default('eager').description('Режим загрузки инструментов MCP (eager рекомендуется для antigravity-acp)'),
  startupTimeoutMs: z.number().min(1000).max(300000).default(DEFAULT_STARTUP_TIMEOUT_MS).description('Таймаут запуска MCP-моста (мс)'),
  toolCallTimeoutMs: z.number().min(5000).max(900000).default(DEFAULT_TOOL_CALL_TIMEOUT_MS).description('Таймаут выполнения вызова инструмента (мс)'),
  failOnStartupError: z.boolean().default(false).description('Прерывать загрузку плагина при ошибке подключения к удалённому хосту'),
});

/**
 * Извлекает список настроенных целевых Windows-хостов и проверяет уникальность serverName.
 */
export function collectConfiguredTargets(config = {}, env = process.env) {
  const rawEntries = [];
  if (config && String(config.host ?? '').trim()) {
    rawEntries.push({
      ...config,
      startupTimeoutMs: config.startupTimeoutMs,
      toolCallTimeoutMs: config.toolCallTimeoutMs,
    });
  }
  if (Array.isArray(config?.additionalHosts)) {
    for (const extra of config.additionalHosts) {
      if (extra && String(extra.host ?? '').trim()) {
        rawEntries.push({
          ...extra,
          startupTimeoutMs: extra.startupTimeoutMs ?? config.startupTimeoutMs,
          toolCallTimeoutMs: extra.toolCallTimeoutMs ?? config.toolCallTimeoutMs,
        });
      }
    }
  }

  const targets = [];
  const seenNames = new Set();
  for (const raw of rawEntries) {
    const resolved = resolveTargetConfig(raw, env);
    if (seenNames.has(resolved.serverName)) {
      throw new Error(
        `Дублируется serverName "${resolved.serverName}" в настройках @devos-dsh/dsh-remote-cua-win. У каждого удалённого хоста должно быть уникальное serverName.`
      );
    }
    seenNames.add(resolved.serverName);
    targets.push(resolved);
  }

  return targets;
}

/**
 * Формирует конфигурацию дочернего stdio MCP-клиента для @deepseek-ai/dsh-mcp-client.
 */
export function buildBridgeConfig(target, globalCfg = {}) {
  return {
    serverName: target.serverName,
    transport: 'stdio',
    command: process.execPath,
    args: [MCP_CLI_ENTRY, ...buildCliArgsFromTarget(target)],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
    },
    toolLoading: SUPPORTED_TOOL_LOADING.includes(globalCfg.toolLoading) ? globalCfg.toolLoading : 'eager',
    startupTimeoutMs: target.startupTimeoutMs ?? globalCfg.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS,
    toolCallTimeoutMs: target.toolCallTimeoutMs ?? globalCfg.toolCallTimeoutMs ?? DEFAULT_TOOL_CALL_TIMEOUT_MS,
    failOnStartupError: Boolean(globalCfg.failOnStartupError ?? false),
  };
}

// Проверяет доступность Host API-ручек DSH и публикует статус в глобальный реестр __DEVOS_API_HEALTH__.
function reportRemoteCuaApiHealth(ctx) {
  const handles = [
    { id: 'tools', kind: 'critical', ok: Boolean(ctx?.tools) },
    { id: 'ctx.plugin', kind: 'critical', ok: typeof ctx?.plugin === 'function' },
    { id: 'ctx.inject', kind: 'optional', ok: typeof ctx?.inject === 'function' },
  ];
  const missing = handles.filter((h) => !h.ok && h.kind === 'critical').map((h) => h.id);
  const degraded = handles.filter((h) => !h.ok && h.kind !== 'critical').map((h) => h.id);
  const store = globalThis.__DEVOS_API_HEALTH__ || (globalThis.__DEVOS_API_HEALTH__ = Object.create(null));
  store['@devos-dsh/dsh-remote-cua-win'] = {
    ...(store['@devos-dsh/dsh-remote-cua-win'] || {}),
    host: { version: readPackageVersion(), ok: missing.length === 0, handles, missing, degraded, checkedAt: Date.now() },
  };
}

/**
 * Точка входа Cordis-плагина в DeepSeek Harness.
 */
export async function apply(ctx, config) {
  reportRemoteCuaApiHealth(ctx);
  registerHostApi(ctx, config);

  if (!['win32', 'linux'].includes(process.platform)) {
    ctx.logger?.warn?.(
      `dsh-remote-cua-win: поддерживаются клиенты Windows и Linux (текущая ОС: ${process.platform}).`
    );
    return;
  }

  const targets = collectConfiguredTargets(config);
  if (targets.length === 0) {
    ctx.logger?.info?.(
      'dsh-remote-cua-win: удалённый Windows-хост ещё не настроен. Укажите host в настройках плагина и выполните install-host.ps1 на целевой машине.'
    );
    return;
  }

  const bridge = await import('@deepseek-ai/dsh-mcp-client');
  if (process.platform === 'linux') {
    if (typeof bridge.createMcpToolDefinition !== 'function') {
      throw new Error('Для Linux требуется DSH с createMcpToolDefinition (проверено на 0.4.0-rc.2).');
    }
    const { registerLinuxTools } = await import('./linux-tools.mjs');
    for (const target of targets) registerLinuxTools(ctx, target, bridge.createMcpToolDefinition);
    return;
  }
  for (const target of targets) {
    ctx.plugin(bridge, buildBridgeConfig(target, config));
  }
}

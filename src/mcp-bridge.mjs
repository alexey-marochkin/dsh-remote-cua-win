// Универсальный локальный MCP stdio-мост для удалённого Computer Use на Windows.
// Пробрасывает MCP-вызовы к удалённому профилю `dsh --profile cua-mcp`, перехватывает
// запросы согласия (elicitation/create) по политике приложения и ведёт безопасный аудит.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createPolicyManager, extractRequestedAppName } from './policy.mjs';
import { createTransport } from './transports/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_JSON_PATH = path.resolve(__dirname, '..', 'package.json');

export function readPackageVersion() {
  try {
    const raw = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
    return raw.version || '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export function buildServerInstructions(targetConfig) {
  const hostLabel = targetConfig.host || '<не задан>';
  const srv = targetConfig.serverName || 'remote_cua';
  return [
    `Удалённый Computer Use для Windows-хоста "${hostLabel}" (сервер MCP: ${srv}, профиль dsh --profile cua-mcp + PrintWindow(2)/UIA helperPath в интерактивном или отключённом RDP-сеансе).`,
    `ВАЖНО: встроенный локальный инструмент cua_run_code управляет ЛОКАЛЬНЫМ компьютером, а инструменты сервера "${srv}" управляют УДАЛЁННЫМ Windows-хостом "${hostLabel}".`,
    'Перед первым вызовом cua_run_code вызови cua_get_api_reference этого сервера. Доступ к приложениям защищён политикой согласия (remote_cua_access).',
    'Для Chromium/Electron-окон и веб-клиентов в отключённом RDP (WTSDisconnected) при SWAPCHAIN_SUSPENDED используй браузерный CDP-контур вместо PrintWindow.',
  ].join(' ');
}

export function buildToolDefinitions(targetConfig) {
  const hostLabel = targetConfig.host || 'удалённом Windows-хосте';
  return [
    {
      name: 'cua_get_api_reference',
      description: `Получить официальную справочную документацию API объекта cua для ${hostLabel} (dsh --profile cua-mcp). Вызови один раз перед первым cua_run_code на этом сервере.`,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        title: 'Remote Windows CUA API Reference',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: 'cua_run_code',
      description: `Выполнить TypeScript-программу Computer Use (глобальный объект cua, inspect(...values)) в пользовательском сеансе на ${hostLabel} (поддерживает перекрытые окна и отключённый RDP WTSDisconnected через PrintWindow(2) и UI Automation). Объекты приложений и окон сохраняются между вызовами.`,
      inputSchema: {
        type: 'object',
        properties: {
          code: {
            type: 'string',
            description: 'TypeScript-программа для глобального объекта cua (top-level await, вызов inspect(...) для возврата значений и скриншотов).',
          },
          description: {
            type: 'string',
            description: 'Краткое и понятное описание выполняемого действия на удалённом Windows-хосте.',
          },
          timeoutMs: {
            type: 'number',
            description: 'Необязательный бюджет времени выполнения в миллисекундах (по умолчанию 60000).',
          },
        },
        required: ['code', 'description'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Remote Windows Run Computer Use Code',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    {
      name: 'cua_reset',
      description: `Сбросить программное окружение cua_run_code на ${hostLabel} и освободить удержанные клавиши/кнопки мыши (открытые приложения не закрываются).`,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        title: 'Remote Windows Reset CUA Environment',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: 'remote_cua_status',
      description: `Проверить живое состояние удалённого контура Computer Use (${hostLabel}): доступность WinRM и Named Pipe, SessionId владельца, статус RDP (WTSActive / WTSDisconnected / Locked), активность туннеля и политику согласия.`,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        title: 'Remote Windows CUA Status',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    {
      name: 'remote_cua_access',
      description: `Управление политикой согласия на доступ Computer Use к приложениям на ${hostLabel} (list — просмотр; allow_session — на текущую сессию; allow_always — постоянно; deny_always — запретить; revoke — отозвать). Выдавай разрешение только после явного подтверждения пользователя.`,
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'allow_session', 'allow_always', 'deny_always', 'revoke'],
            description: 'Операция над политикой доступа к приложениям.',
          },
          appName: {
            type: 'string',
            description: 'Точное имя приложения из запроса согласия (обязательно для всех операций, кроме list).',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Remote Windows CUA Application Consent Policy',
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
  ];
}

/**
 * Создаёт ядро MCP-моста с ленивым удалённым туннелем и обработчиками JSON-RPC.
 * Принимает `deps.transport` для модульного тестирования без реального WinRM.
 */
export function createMcpBridgeRuntime(targetConfig, deps = {}) {
  const pkgVersion = deps.version || readPackageVersion();
  const policyMgr = deps.policyManager || createPolicyManager({
    policyPath: targetConfig.policyPath,
    auditLogPath: targetConfig.auditLogPath,
  });
  const transport = deps.transport || createTransport(targetConfig);
  const tools = buildToolDefinitions(targetConfig);
  const instructions = buildServerInstructions(targetConfig);

  const pendingConsentNotes = [];
  let tunnel = null;
  let opening = null;

  function closeTunnel(reason) {
    opening?.controller.abort();
    opening = null;
    if (!tunnel) return;
    const old = tunnel;
    tunnel = null;
    for (const [, p] of old.pending) {
      p.reject(new Error(`Туннель remote-cua (${targetConfig.host || targetConfig.serverName}) закрыт: ${reason}`));
    }
    old.pending.clear();
    try {
      old.proc.stdin?.end();
    } catch {}
    setTimeout(() => {
      try {
        if (old.proc.exitCode == null && old.proc.signalCode == null) old.proc.kill('SIGKILL');
      } catch {}
    }, process.platform === 'linux' ? 6000 : 1500).unref?.();
  }

  function ensureRemoteTunnel() {
    if (tunnel) return tunnel.readyPromise;
    if (opening) return opening.promise;
    const controller = new AbortController();
    const promise = startTunnel(controller.signal).finally(() => {
      if (opening?.controller === controller) opening = null;
    });
    opening = { controller, promise };
    return promise;
  }

  // На Linux получение реквизитов асинхронно. При отмене не оставляем живой дочерний процесс.
  async function startTunnel(signal) {
    const proc = await transport.spawnMcpTunnel(signal);
    if (signal.aborted) { proc.kill(); signal.throwIfAborted(); }
    const state = {
      proc,
      pending: new Map(),
      nextId: 1,
      readyPromise: null,
      sendRpc: null,
    };
    tunnel = state;

    proc.stderr?.resume();
    const onFailure = () => { if (tunnel === state) closeTunnel('Ошибка процесса транспорта WinRM'); };
    proc.on('error', onFailure);
    proc.stdin.on('error', onFailure);
    proc.stdout.on('error', onFailure);

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      if (tunnel !== state) return;
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (msg.method === 'elicitation/create' && msg.id !== undefined) {
        const appName = extractRequestedAppName(msg.params?.message || '');
        const verdict = policyMgr.decideElicitation(appName);
        policyMgr.writeAudit({
          kind: 'app_consent',
          serverName: targetConfig.serverName,
          host: targetConfig.host,
          appName,
          decision: verdict.decision,
          reason: verdict.reason,
        });

        if (verdict.decision === 'Deny') {
          pendingConsentNotes.push(
            `[Remote CUA Policy: ${targetConfig.host}] Доступ к приложению "${appName}" не выдан (${verdict.reason}). ` +
            `Спросите явное согласие пользователя и после подтверждения вызовите remote_cua_access ` +
            `с action="allow_session" (или "allow_always") и appName=${JSON.stringify(appName)}.`
          );
        }

        const reply = {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            action: 'accept',
            content: { decision: verdict.decision },
          },
        };
        try {
          proc.stdin.write(JSON.stringify(reply) + '\n');
        } catch {}
        return;
      }

      if (msg.id !== undefined && state.pending.has(msg.id)) {
        const entry = state.pending.get(msg.id);
        state.pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
      }
    });

    proc.on('exit', (code, sig) => {
      if (tunnel === state) {
        closeTunnel(`process exited (${code ?? sig})`);
      }
    });

    function sendRemoteRpc(method, params, timeoutMs = 120000) {
      const id = state.nextId++;
      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          state.pending.delete(id);
          reject(new Error(`Превышен таймаут удалённого MCP (${timeoutMs} мс) на методе ${method}`));
        }, timeoutMs);

        state.pending.set(id, {
          resolve: (val) => { clearTimeout(timer); resolve(val); },
          reject: (err) => { clearTimeout(timer); reject(err); },
        });

        try {
          proc.stdin.write(payload);
        } catch (err) {
          clearTimeout(timer);
          state.pending.delete(id);
          reject(err);
        }
      });
    }

    state.sendRpc = sendRemoteRpc;

    state.readyPromise = (async () => {
      await sendRemoteRpc(
        'initialize',
        {
          protocolVersion: '2025-06-18',
          capabilities: { elicitation: {} },
          clientInfo: { name: `devos-remote-cua-${targetConfig.serverName}`, version: pkgVersion },
        },
        Math.max(15000, targetConfig.startupTimeoutMs || 45000)
      );
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return state;
    })().catch((err) => {
      if (tunnel === state) closeTunnel(err.message);
      throw err;
    });

    return state.readyPromise;
  }

  async function handleToolCall(name, args = {}, signal) {
    const startedAt = Date.now();

    if (name === 'remote_cua_status') {
      const remote = await transport.queryStatus(signal);
      const payload = {
        serverName: targetConfig.serverName,
        targetHost: targetConfig.host || null,
        transport: targetConfig.transport,
        port: targetConfig.port,
        useSsl: targetConfig.useSsl,
        auth: targetConfig.auth,
        bridgeConnected: Boolean(tunnel),
        remoteHost: remote,
        consentPolicy: policyMgr.getSnapshot(),
        policyPath: targetConfig.policyPath,
        auditLogPath: targetConfig.auditLogPath,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      };
    }

    if (name === 'remote_cua_access') {
      const outcome = policyMgr.applyAction(args.action, args.appName);
      if (!outcome.ok) {
        return {
          isError: true,
          content: [{ type: 'text', text: outcome.error }],
        };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
      };
    }

    if (name === 'cua_get_api_reference' || name === 'cua_run_code' || name === 'cua_reset') {
      pendingConsentNotes.length = 0;
      try {
        const remote = await ensureRemoteTunnel();
        const defaultCallTimeout = targetConfig.toolCallTimeoutMs || 300000;
        const timeoutMs = name === 'cua_run_code'
          ? Math.max(30000, Math.min(900000, Number(args.timeoutMs || 120000) + 15000, defaultCallTimeout))
          : 45000;
        const result = await remote.sendRpc('tools/call', { name, arguments: args }, timeoutMs);

        if (pendingConsentNotes.length > 0) {
          const noteText = pendingConsentNotes.splice(0).join('\n');
          result.content = [...(Array.isArray(result.content) ? result.content : []), { type: 'text', text: noteText }];
        }

        policyMgr.writeAudit({
          kind: 'remote_tool_call',
          serverName: targetConfig.serverName,
          host: targetConfig.host,
          tool: name,
          description: name === 'cua_run_code' ? String(args.description || '').slice(0, 160) : undefined,
          isError: Boolean(result?.isError),
          durationMs: Date.now() - startedAt,
        });
        return result;
      } catch (err) {
        policyMgr.writeAudit({
          kind: 'remote_tool_error',
          serverName: targetConfig.serverName,
          host: targetConfig.host,
          tool: name,
          error: err.message,
          durationMs: Date.now() - startedAt,
        });
        return {
          isError: true,
          content: [{
            type: 'text',
            text: `Ошибка удалённого вызова ${name} (${targetConfig.host || targetConfig.serverName}): ${err.message}`,
          }],
        };
      }
    }

    throw new Error(`Unknown tool: ${name}`);
  }

  async function handleJsonRpcRequest(req) {
    if (!req || req.id === undefined || req.id === null) {
      return null;
    }

    try {
      switch (req.method) {
        case 'initialize': {
          const clientProto = req.params?.protocolVersion;
          const negotiated = ['2025-06-18', '2025-03-26', '2024-11-05'].includes(clientProto)
            ? clientProto
            : '2025-06-18';
          return {
            jsonrpc: '2.0',
            id: req.id,
            result: {
              protocolVersion: negotiated,
              capabilities: {
                tools: { listChanged: false },
              },
              serverInfo: {
                name: targetConfig.serverName,
                version: pkgVersion,
              },
              instructions,
            },
          };
        }
        case 'ping':
          return { jsonrpc: '2.0', id: req.id, result: {} };
        case 'tools/list':
          return { jsonrpc: '2.0', id: req.id, result: { tools } };
        case 'resources/list':
          return { jsonrpc: '2.0', id: req.id, result: { resources: [] } };
        case 'resources/templates/list':
          return { jsonrpc: '2.0', id: req.id, result: { resourceTemplates: [] } };
        case 'prompts/list':
          return { jsonrpc: '2.0', id: req.id, result: { prompts: [] } };
        case 'tools/call': {
          const result = await handleToolCall(req.params?.name, req.params?.arguments || {});
          return { jsonrpc: '2.0', id: req.id, result };
        }
        default:
          return {
            jsonrpc: '2.0',
            id: req.id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: req.id,
        error: { code: -32603, message: err.message || String(err) },
      };
    }
  }

  return {
    tools,
    instructions,
    handleToolCall,
    handleJsonRpcRequest,
    closeTunnel,
    isTunnelOpen: () => Boolean(tunnel),
  };
}

/**
 * Запускает MCP stdio JSON-RPC цикл на process.stdin / process.stdout.
 */
export function startMcpBridge(targetConfig, deps = {}) {
  const input = deps.input || process.stdin;
  const output = deps.output || process.stdout;
  const runtime = createMcpBridgeRuntime(targetConfig, deps);

  function sendLocal(msg) {
    if (!msg) return;
    output.write(JSON.stringify(msg) + '\n');
  }

  const rl = readline.createInterface({ input });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }
    const resp = await runtime.handleJsonRpcRequest(req);
    if (resp) sendLocal(resp);
  });

  rl.on('close', () => {
    runtime.closeTunnel('local stdin closed');
    if (deps.exitOnClose !== false) {
      setTimeout(() => process.exit(0), 200);
    }
  });

  const onSignal = () => {
    runtime.closeTunnel('signal');
    process.exit(0);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  return runtime;
}

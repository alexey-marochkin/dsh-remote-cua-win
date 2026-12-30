// На Linux адаптер MCP работает внутри Host, секреты читает только при создании транспорта.
import { RAM_CREDENTIAL_MARKER } from './config.mjs';
import { buildServerInstructions, buildToolDefinitions, createMcpBridgeRuntime } from './mcp-bridge.mjs';
import { createLinuxTransport } from './transports/linux.mjs';
import { clearRamCredential, onRamCredentialCleared, readLinuxCredential } from './linux-credentials.mjs';

// Состояние согласия и открытый туннель отдельны для каждого агента и хоста.
export function registerLinuxTools(ctx, target, adapt, options = {}) {
  const sessions = new Map();
  const isRam = target.credentialPath === RAM_CREDENTIAL_MARKER;
  const transport = options.transport || createLinuxTransport(target, {
    getCredential: () => readLinuxCredential(ctx, target),
    onAuthFailure: isRam ? () => clearRamCredential(target.serverName, 'auth_failed') : undefined,
  });
  function dispose(agent) {
    const entry = sessions.get(agent);
    if (!entry) return;
    sessions.delete(agent);
    entry.lifetime.abort();
    entry.runtime.closeTunnel('Сеанс завершён');
  }
  function reset() {
    for (const agent of sessions.keys()) dispose(agent);
  }
  ctx.on('agent/disposed', ({ agent }) => dispose(agent));
  if (target.credentialPath && !isRam) ctx.on('credentials/record-updated', key => {
    if (String(key).startsWith('remote-cua-win/')) reset();
  });
  const offRam = isRam ? onRamCredentialCleared(target.serverName, () => reset()) : () => {};
  ctx.effect(() => () => { offRam(); reset(); }, `remote-cua: ${target.serverName}`);

  // Одна операция на сеанс: ответ на запрос согласия не попадёт в соседний вызов.
  async function call(tool, args, exec) {
    const agent = exec.agent;
    if (!agent) throw new Error('Не определена сессия DSH.');
    if (!sessions.has(agent)) sessions.set(agent, {
      runtime: createMcpBridgeRuntime(target, { transport }), lifetime: new AbortController(), busy: false,
    });
    const entry = sessions.get(agent);
    if (entry.busy) throw new Error('Дождитесь завершения предыдущей операции CUA.');
    const signals = [entry.lifetime.signal, AbortSignal.timeout(target.toolCallTimeoutMs)];
    if (exec.signal) signals.push(exec.signal);
    const signal = AbortSignal.any(signals);
    const abort = () => entry.runtime.closeTunnel('Операция отменена');
    signal.throwIfAborted();
    entry.busy = true;
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (tool === 'remote_cua_access' && ['allow_session', 'allow_always'].includes(args.action)) {
        const result = await ctx.get('approval')?.request({ agent, toolName: exec.name, callId: exec.callId,
          reason: `Доступ к приложению ${JSON.stringify(args.appName)} на ${target.host}: ${args.action}`, signal });
        if (result !== 'allowed-once') throw new Error('Доступ не подтверждён пользователем.');
      }
      signal.throwIfAborted();
      const response = await entry.runtime.handleToolCall(tool, args, signal);
      signal.throwIfAborted();
      if (tool === 'remote_cua_access' && ['revoke', 'deny_always'].includes(args.action)) reset();
      return response;
    } finally {
      entry.busy = false;
      signal.removeEventListener('abort', abort);
    }
  }
  for (const tool of buildToolDefinitions(target)) {
    const name = `mcp__${target.serverName}__${tool.name}`;
    const definition = adapt(ctx, { name, rawName: tool.name, inputSchema: tool.inputSchema,
      description: tool.description, call: (args, exec) => call(tool.name, args, exec) });
    if (tool.name === 'cua_get_api_reference') definition.guidance = {
      section: `mcp:${target.serverName}`, order: 'MCP_SERVERS', text: buildServerInstructions(target),
    };
    ctx.tools.register(definition);
  }
}

// Тесты MCP JSON-RPC моста, перехвата elicitation/create и CLI-флагов --self-test / stdio.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveTargetConfig } from '../src/config.mjs';
import { createMcpBridgeRuntime } from '../src/mcp-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'dsh-remote-cua-mcp.mjs');

function createMockTunnelProcess() {
  const proc = new EventEmitter();
  proc.killed = false;
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.kill = () => { proc.killed = true; };

  const decisionsSeen = [];
  const rl = readline.createInterface({ input: proc.stdin });
  rl.on('line', (line) => {
    const req = JSON.parse(line);
    if (req.method === 'initialize') {
      proc.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: { protocolVersion: '2025-06-18', capabilities: {} },
      }) + '\n');
      return;
    }
    if (req.method === 'tools/call') {
      const elicitationId = 900 + req.id;
      const onReply = (replyLine) => {
        const msg = JSON.parse(replyLine);
        if (msg.id === elicitationId) {
          rl.off('line', onReply);
          const decision = msg.result?.content?.decision;
          decisionsSeen.push(decision);
          proc.stdout.write(JSON.stringify({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              isError: decision === 'Deny',
              content: [{ type: 'text', text: `mock decision=${decision}` }],
            },
          }) + '\n');
        }
      };
      rl.on('line', onReply);
      proc.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: elicitationId,
        method: 'elicitation/create',
        params: { message: 'Allow agent to capture, and control Notepad?' },
      }) + '\n');
    }
  });

  proc.decisionsSeen = decisionsSeen;
  return proc;
}

test('createMcpBridgeRuntime: initialize, tools/list, status и политика elicitation/create', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-cua-bridge-'));
  try {
    const cfg = resolveTargetConfig({
      host: 'win-test-01',
      serverName: 'win_test',
      policyPath: path.join(tmpDir, 'policy.json'),
      auditLogPath: path.join(tmpDir, 'audit.jsonl'),
    });

    let mockProc;
    const runtime = createMcpBridgeRuntime(cfg, {
      transport: {
        queryStatus: async () => ({ ok: true, host: 'WIN-TEST-01', sessionId: 2, wtsState: 'WTSDisconnected', sessionLocked: false }),
        spawnMcpTunnel: () => {
          mockProc = createMockTunnelProcess();
          return mockProc;
        },
      },
    });

    const initResp = await runtime.handleJsonRpcRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18' },
    });
    assert.equal(initResp.result.serverInfo.name, 'win_test');
    assert.match(initResp.result.instructions, /win-test-01/);

    const listResp = await runtime.handleJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = listResp.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      'cua_get_api_reference',
      'cua_run_code',
      'cua_reset',
      'remote_cua_status',
      'remote_cua_access',
    ]);

    const statusResp = await runtime.handleJsonRpcRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'remote_cua_status', arguments: {} },
    });
    const statusJson = JSON.parse(statusResp.result.content[0].text);
    assert.equal(statusJson.remoteHost.wtsState, 'WTSDisconnected');

    // Первый вызов должен отклониться и добавить подсказку remote_cua_access
    const deniedResp = await runtime.handleJsonRpcRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'cua_run_code', arguments: { code: 'return 1', description: 'test' } },
    });
    assert.equal(deniedResp.result.isError, true);
    assert.match(deniedResp.result.content.map((c) => c.text).join('\n'), /remote_cua_access/);

    // Разрешаем Notepad на текущую сессию
    await runtime.handleJsonRpcRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'remote_cua_access', arguments: { action: 'allow_session', appName: 'Notepad' } },
    });

    const allowedResp = await runtime.handleJsonRpcRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'cua_run_code', arguments: { code: 'return 2', description: 'test 2' } },
    });
    assert.equal(allowedResp.result.isError, false);
    assert.deepEqual(mockProc.decisionsSeen, ['Deny', 'Allow for this session']);

    runtime.closeTunnel('test finished');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI: --self-test и реальный stdio JSON-RPC initialize / tools/list', async () => {
  const selfTest = spawnSync(process.execPath, [CLI_PATH, '--self-test', '--host', '192.0.2.10', '--server-name', 'lab_win'], {
    encoding: 'utf8',
  });
  assert.equal(selfTest.status, 0);
  const parsed = JSON.parse(selfTest.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.tunnelScriptExists, true);
  assert.equal(parsed.targetConfig.serverName, 'lab_win');

  const child = spawn(process.execPath, [CLI_PATH, '--host', '192.0.2.10', '--server-name', 'lab_win'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (l) => lines.push(JSON.parse(l)));

  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  child.stdin.end();

  await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'lab_win');
  assert.equal(lines[1].result.tools.length, 5);
});

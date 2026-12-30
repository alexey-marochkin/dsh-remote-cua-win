// Модульные тесты конфигурации, политики согласия и схемы Cordis-плагина.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildCliArgsFromTarget,
  expandUserPath,
  parseCliArgs,
  resolveTargetConfig,
  validateServerName,
} from '../src/config.mjs';
import { createPolicyManager, extractRequestedAppName } from '../src/policy.mjs';
import { apply, buildBridgeConfig, collectConfiguredTargets, Config } from '../src/dsh-plugin.mjs';

test('resolveTargetConfig и parseCliArgs корректно обрабатывают параметры и дефолты', () => {
  const { options, flags } = parseCliArgs([
    '--host', 'win-srv-01.example.local',
    '--server-name=srv01',
    '--ssl',
    '--skip-ca-check',
    '--auth', 'Kerberos',
    '--cred', '%LOCALAPPDATA%\\DevOS\\remote-cua\\credentials\\srv01.xml',
  ]);
  assert.equal(flags.help, false);
  assert.equal(flags.selfTest, false);

  const fakeEnv = { LOCALAPPDATA: path.join(os.tmpdir(), 'fake-local') };
  const resolved = resolveTargetConfig(options, fakeEnv);
  assert.equal(resolved.host, 'win-srv-01.example.local');
  assert.equal(resolved.serverName, 'srv01');
  assert.equal(resolved.useSsl, true);
  assert.equal(resolved.skipCaCheck, true);
  assert.equal(resolved.port, 5986);
  assert.equal(resolved.auth, 'Kerberos');
  assert.equal(
    resolved.credentialPath,
    `${fakeEnv.LOCALAPPDATA}\\DevOS\\remote-cua\\credentials\\srv01.xml`
  );

  const cliArgs = buildCliArgsFromTarget(resolved);
  assert.ok(cliArgs.includes('--ssl'));
  assert.ok(cliArgs.includes('--skip-ca-check'));
  assert.ok(cliArgs.includes('--server-name'));

  const reparsed = parseCliArgs(cliArgs);
  const reResolved = resolveTargetConfig(reparsed.options, fakeEnv);
  assert.deepEqual(reResolved, resolved);
});

test('validateServerName отклоняет слишком длинные или некорректные имена', () => {
  assert.equal(validateServerName('win_01'), 'win_01');
  assert.throws(() => validateServerName('bad name with spaces'));
  assert.throws(() => validateServerName('a'.repeat(33)));
});

test('expandUserPath раскрывает домашний каталог и %VAR%', () => {
  const expanded = expandUserPath('~/test.xml', {});
  assert.equal(expanded, path.join(os.homedir(), 'test.xml'));
});

test('политика согласия: deny_until_granted, allow_session, allow_always, deny_always, revoke и аудит', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-cua-policy-'));
  try {
    const policyPath = path.join(tmpDir, 'policy.json');
    const auditLogPath = path.join(tmpDir, 'audit.jsonl');
    const pm = createPolicyManager({ policyPath, auditLogPath });

    assert.equal(extractRequestedAppName('Allow agent to capture, and control Notepad?'), 'Notepad');
    assert.deepEqual(pm.decideElicitation('Notepad'), { decision: 'Deny', reason: 'not_granted_yet' });

    const s1 = pm.applyAction('allow_session', 'Notepad');
    assert.equal(s1.ok, true);
    assert.deepEqual(pm.decideElicitation('notepad'), { decision: 'Allow for this session', reason: 'session_allowed' });

    pm.applyAction('allow_always', 'Calculator');
    assert.ok(fs.existsSync(policyPath));
    // Новый менеджер читает сохранённый файл политики с диска
    const pm2 = createPolicyManager({ policyPath, auditLogPath });
    assert.deepEqual(pm2.decideElicitation('calculator'), { decision: 'Allow for this session', reason: 'always_allowed' });

    pm2.applyAction('deny_always', 'Calculator');
    assert.deepEqual(pm2.decideElicitation('Calculator'), { decision: 'Deny', reason: 'always_denied' });

    pm2.applyAction('revoke', 'Calculator');
    assert.deepEqual(pm2.decideElicitation('Calculator'), { decision: 'Deny', reason: 'not_granted_yet' });

    const lines = fs.readFileSync(auditLogPath, 'utf8').trim().split('\n');
    assert.ok(lines.length >= 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('DSH-плагин: Config Schemastery, multi-host, buildBridgeConfig и пустая инициализация', async () => {
  const defaultCfg = Config(undefined);
  assert.equal(defaultCfg.serverName, 'remote_cua');
  assert.equal(defaultCfg.toolLoading, 'eager');
  assert.deepEqual(defaultCfg.additionalHosts, []);

  let loggedInfo = '';
  let loggedWarn = '';
  await apply({
    logger: {
      info: (m) => { loggedInfo = m; },
      warn: (m) => { loggedWarn = m; },
    },
  }, defaultCfg);
  if (['win32', 'linux'].includes(process.platform)) {
    assert.match(loggedInfo, /не настроен/i);
  } else {
    assert.match(loggedWarn, /Windows.*Linux/i);
  }

  const multiCfg = Config({
    host: '10.10.0.10',
    serverName: 'win_main',
    additionalHosts: [
      { host: '10.10.0.11', serverName: 'win_1c', port: 5986, useSsl: true },
    ],
  });
  const targets = collectConfiguredTargets(multiCfg);
  assert.equal(targets.length, 2);
  assert.equal(targets[0].serverName, 'win_main');
  assert.equal(targets[1].serverName, 'win_1c');
  assert.equal(targets[1].port, 5986);

  const bridgeCfg = buildBridgeConfig(targets[0], multiCfg);
  assert.equal(bridgeCfg.transport, 'stdio');
  assert.equal(bridgeCfg.serverName, 'win_main');
  assert.equal(bridgeCfg.toolLoading, 'eager');
  assert.equal(bridgeCfg.env.ELECTRON_RUN_AS_NODE, '1');

  assert.throws(() => collectConfiguredTargets({
    host: '10.10.0.10',
    serverName: 'dup',
    additionalHosts: [{ host: '10.10.0.11', serverName: 'dup' }],
  }));
});

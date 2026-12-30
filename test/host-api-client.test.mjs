// Модульные тесты хост-API (/api/remote-cua-win) и клиентского UI-модуля src/client.js.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  HOST_API_ROUTE,
  configToUiState,
  createHostApiHandler,
  listSavedCredentialFiles,
  saveDpapiCredential,
  uiStateToConfig,
} from '../src/host-api.mjs';
import { Config } from '../src/dsh-plugin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('configToUiState и uiStateToConfig выполняют round-trip для 0, 1 и 2 хостов и валидируют ошибки', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-cua-ui-state-'));
  try {
    const fakeEnv = { LOCALAPPDATA: tmpDir };

    // 0 хостов
    const emptyCfg = Config(undefined);
    const emptyUi = configToUiState(emptyCfg, fakeEnv);
    assert.equal(emptyUi.hosts.length, 0);
    assert.equal(emptyUi.global.toolLoading, 'eager');
    const backEmpty = uiStateToConfig(emptyUi);
    assert.equal(backEmpty.host, '');
    assert.deepEqual(backEmpty.additionalHosts, []);
    assert.deepEqual(Config(backEmpty), Config(emptyCfg));

    // 1 хост
    const oneCfg = Config({
      host: 'win-srv-01.example.local',
      serverName: 'win_01',
      port: 5986,
      useSsl: true,
      auth: 'Kerberos',
    });
    const oneUi = configToUiState(oneCfg, fakeEnv);
    assert.equal(oneUi.hosts.length, 1);
    assert.equal(oneUi.hosts[0].host, 'win-srv-01.example.local');
    assert.equal(oneUi.hosts[0].serverName, 'win_01');
    assert.equal(oneUi.hosts[0].port, 5986);
    assert.equal(oneUi.hosts[0].useSsl, true);
    const backOne = uiStateToConfig(oneUi);
    assert.equal(backOne.host, 'win-srv-01.example.local');
    assert.deepEqual(backOne.additionalHosts, []);

    // 2 хоста
    const twoCfg = Config({
      host: 'win-srv-01.example.local',
      serverName: 'win_01',
      additionalHosts: [
        { host: 'win-srv-02.example.local', serverName: 'win_02', port: 5986, useSsl: true },
      ],
      toolLoading: 'on-demand',
      startupTimeoutMs: 45000,
      toolCallTimeoutMs: 120000,
      failOnStartupError: true,
    });
    const twoUi = configToUiState(twoCfg, fakeEnv);
    assert.equal(twoUi.hosts.length, 2);
    assert.equal(twoUi.hosts[1].serverName, 'win_02');
    const backTwo = uiStateToConfig(twoUi);
    assert.equal(backTwo.additionalHosts.length, 1);
    assert.equal(backTwo.additionalHosts[0].host, 'win-srv-02.example.local');
    assert.equal(backTwo.toolLoading, 'on-demand');
    assert.equal(backTwo.failOnStartupError, true);

    // Ошибки валидации
    assert.throws(() => uiStateToConfig({
      hosts: [
        { host: 'a.local', serverName: 'dup_name', port: 5985 },
        { host: 'b.local', serverName: 'dup_name', port: 5985 },
      ],
      global: twoUi.global,
    }), /Дублируется serverName/);

    assert.throws(() => uiStateToConfig({
      hosts: [{ host: 'a.local', serverName: 'ok_srv', port: 70000 }],
      global: twoUi.global,
    }), /порт/i);

    assert.throws(() => uiStateToConfig({
      hosts: [{ host: 'a.local', serverName: 'ok_srv', port: 5985, pipePrefix: 'bad prefix!' }],
      global: twoUi.global,
    }), /Named Pipe/);

    assert.throws(() => uiStateToConfig({
      hosts: [{ host: '', serverName: 'ok_srv', port: 5985 }],
      global: twoUi.global,
    }), /host/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createHostApiHandler обрабатывает state, saveConfig, testHost, policyAction, saveCredential и CSRF-защиту', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-cua-api-'));
  try {
    const fakeEnv = { LOCALAPPDATA: tmpDir };
    const credDir = path.join(tmpDir, 'DevOS', 'remote-cua', 'credentials');
    fs.mkdirSync(credDir, { recursive: true });
    fs.writeFileSync(path.join(credDir, 'prod01.xml'), '<Objs />', 'utf8');

    const listedCreds = listSavedCredentialFiles(fakeEnv);
    assert.equal(listedCreds.length, 1);
    assert.equal(listedCreds[0].profile, 'prod01');

    let storedConfig = Config({
      host: 'win-srv-01.example.local',
      serverName: 'win_01',
      credentialPath: path.join(credDir, 'prod01.xml'),
    });

    const entry = {
      id: 'remote-cua-win',
      fiber: null,
      options: {
        id: 'remote-cua-win',
        name: '@devos-dsh/dsh-remote-cua-win',
        config: storedConfig,
      },
    };
    let editRowCalls = 0;
    const mockConfigEditor = {
      entries: () => [entry],
      configuration: () => [{ entry, inherited: {}, override: storedConfig, inserted: true }],
      editRow: async (targetEntry, change) => {
        assert.equal(targetEntry, entry);
        editRowCalls += 1;
        storedConfig = change(entry.options.config, {});
        entry.options.config = storedConfig;
      },
    };
    const mockCtx = {
      get: (key) => (key === 'configEditor' ? mockConfigEditor : undefined),
    };

    const handler = createHostApiHandler(mockCtx, storedConfig, {
      platform: 'win32',
      env: fakeEnv,
      createTransport: (target) => ({
        queryStatus: async () => ({
          ok: true,
          host: target.host,
          sessionId: 4,
          wtsState: 'WTSActive',
          sessionLocked: false,
          helperExists: true,
        }),
      }),
      saveCredentialFn: async ({ profileName, userName }) => ({
        profile: profileName,
        userName,
        credentialPath: path.join(credDir, `${profileName}.xml`),
      }),
    });

    const send = (body, headers = {}) => handler(new Request(`http://127.0.0.1${HOST_API_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }));

    // 1. Cross-site и неверный content-type отклоняются с 403
    const csrfRes = await send({ action: 'state' }, { 'sec-fetch-site': 'cross-site' });
    assert.equal(csrfRes.status, 403);
    const badCtRes = await handler(new Request(`http://127.0.0.1${HOST_API_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{}',
    }));
    assert.equal(badCtRes.status, 403);

    // 2. state
    const stateRes = await send({ action: 'state' });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.ok, true);
    assert.equal(stateJson.canEdit, true);
    assert.equal(stateJson.config.hosts.length, 1);
    assert.equal(stateJson.config.hosts[0].credentialExists, true);
    assert.equal(stateJson.credentials.length, 1);

    // 3. testHost
    const testRes = await send({
      action: 'testHost',
      hostConfig: { host: 'win-srv-01.example.local', serverName: 'win_01', port: 5985 },
    });
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.status.ok, true);
    assert.equal(testJson.status.sessionId, 4);

    const badTestRes = await send({
      action: 'testHost',
      hostConfig: { host: '', serverName: 'win_01' },
    });
    assert.equal(badTestRes.status, 400);

    // 4. policyAction (allow_always -> list -> revoke; allow_session запрещён)
    const polAllow = await send({
      action: 'policyAction',
      hostConfig: { host: 'win-srv-01.example.local', serverName: 'win_01' },
      policyAction: 'allow_always',
      appName: 'Notepad',
    });
    assert.equal(polAllow.status, 200);
    const polAllowJson = await polAllow.json();
    assert.deepEqual(polAllowJson.policy.alwaysAllowed, ['Notepad']);

    const polRevoke = await send({
      action: 'policyAction',
      hostConfig: { host: 'win-srv-01.example.local', serverName: 'win_01' },
      policyAction: 'revoke',
      appName: 'Notepad',
    });
    assert.equal(polRevoke.status, 200);
    assert.deepEqual((await polRevoke.json()).policy.alwaysAllowed, []);

    const polSession = await send({
      action: 'policyAction',
      hostConfig: { host: 'win-srv-01.example.local', serverName: 'win_01' },
      policyAction: 'allow_session',
      appName: 'Notepad',
    });
    assert.equal(polSession.status, 400);

    // 5. saveCredential (через мок + проверка строгой валидации имени профиля на win32)
    const credRes = await send({
      action: 'saveCredential',
      profileName: 'srv02',
      userName: 'DOMAIN\\user',
      password: 'secret',
    });
    assert.equal(credRes.status, 200);
    const credJson = await credRes.json();
    assert.equal(credJson.ok, true);
    assert.equal(credJson.password, undefined);

    if (process.platform === 'win32') {
      assert.throws(() => saveDpapiCredential({
        profileName: '../evil',
        userName: 'DOMAIN\\user',
        password: 'secret',
      }, fakeEnv), /Некорректное имя профиля/);
      assert.throws(() => saveDpapiCredential({
        profileName: 'valid',
        userName: '',
        password: 'secret',
      }, fakeEnv), /имя пользователя/);
    }

    // 6. saveConfig
    const saveRes = await send({
      action: 'saveConfig',
      hosts: [
        { host: 'win-srv-01.example.local', serverName: 'win_01', port: 5986, useSsl: true },
        { host: 'win-srv-02.example.local', serverName: 'win_02', port: 5985, useSsl: false },
      ],
      global: {
        toolLoading: 'eager',
        startupTimeoutMs: 25000,
        toolCallTimeoutMs: 180000,
        failOnStartupError: false,
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(editRowCalls, 1);
    assert.equal(storedConfig.useSsl, true);
    assert.equal(storedConfig.additionalHosts.length, 1);
    assert.equal(storedConfig.additionalHosts[0].serverName, 'win_02');

    // 7. Отсутствующий configEditor -> 409
    const roHandler = createHostApiHandler({ get: () => undefined }, storedConfig, { env: fakeEnv });
    const roSave = await roHandler(new Request(`http://127.0.0.1${HOST_API_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'saveConfig',
        hosts: [],
        global: { toolLoading: 'eager', startupTimeoutMs: 30000, toolCallTimeoutMs: 300000, failOnStartupError: false },
      }),
    }));
    assert.equal(roSave.status, 409);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/client.js загружается через __ModuleLoader__ и регистрирует слоты settings.connections.item и plugins.bundle.config', () => {
  const clientCode = fs.readFileSync(path.join(ROOT, 'src', 'client.js'), 'utf8');
  let loadedModule = null;

  const mockReact = {
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children: children.flat(Infinity),
    }),
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (val) => ({ current: val }),
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) {
          loadedModule = spec;
        },
      },
    },
    console,
    setTimeout,
    clearTimeout,
  };

  vm.runInNewContext(clientCode, sandbox, { filename: 'src/client.js' });
  assert.ok(loadedModule, '__ModuleLoader__.load должен быть вызван');
  assert.equal(loadedModule.id, '@devos-dsh/dsh-remote-cua-win');

  const plugin = loadedModule.factory((id) => {
    if (id === 'react') return mockReact;
    throw new Error(`Unexpected require: ${id}`);
  });

  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale']);

  const registeredLocales = {};
  const registeredSlots = [];
  const mockCtx = {
    effect(fn) {
      fn();
      return () => {};
    },
    locale: {
      register(ns, dicts) {
        registeredLocales[ns] = dicts;
        return () => {};
      },
      bind(ns) {
        return (key) => registeredLocales[ns]?.ru?.[key] ?? key;
      },
    },
    slots: {
      inject(slotName, factory) {
        factory();
        return () => {};
      },
      register(options, component) {
        registeredSlots.push({ options, component });
        return () => {};
      },
    },
  };

  plugin.apply(mockCtx);

  assert.ok(registeredLocales['remote-cua-win']?.ru?.title);
  assert.ok(registeredLocales['remote-cua-win']?.en?.title);
  assert.equal(registeredLocales['remote-cua-win'].ru.title, 'Удалённое управление Windows');
  assert.equal(registeredLocales['remote-cua-win'].en.title, 'Remote Windows Control');

  const connSlot = registeredSlots.find((s) => s.options.name === 'settings.connections.item');
  assert.ok(connSlot, 'Должен быть зарегистрирован слот settings.connections.item');
  assert.equal(connSlot.options.id, 'remote-cua-win');
  assert.equal(connSlot.options.order, 20);
  assert.equal(connSlot.options.label(), 'Удалённое управление Windows');

  const bundleSlot = registeredSlots.find((s) => s.options.name === 'plugins.bundle.config');
  assert.ok(bundleSlot, 'Должен быть зарегистрирован слот plugins.bundle.config');
  assert.equal(bundleSlot.options.key, '@devos-dsh/dsh-remote-cua-win');
  assert.equal(typeof bundleSlot.component({ view: 'summary' }), 'string');

  const bundleEl = bundleSlot.component({ view: 'page' });
  assert.equal(typeof bundleEl.type, 'function');
  const renderedBundle = bundleEl.type(bundleEl.props);
  assert.equal(renderedBundle.props.className, 'rcua-root');
  const bundleForm = renderedBundle.children.find((c) => c && c.type === 'form');
  assert.ok(bundleForm, 'В слоте plugins.bundle.config панель должна быть раскрыта сразу');

  const connEl = connSlot.component({});
  assert.equal(typeof connEl.type, 'function');
  const renderedConn = connEl.type(connEl.props);
  assert.equal(renderedConn.props.className, 'rcua-root');
  const triggerBtn = renderedConn.children.find((c) => c && c.props && c.props.className === 'rcua-trigger');
  assert.ok(triggerBtn, 'В слоте settings.connections.item должна рендериться кнопка-триггер .rcua-trigger');
});

// Только фиктивные данные и локальные заглушки: без сети, профиля DSH и PowerShell.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostApiHandler, HOST_API_ROUTE } from '../src/host-api.mjs';
import { linuxCredentialState, readLinuxCredential, saveLinuxCredential } from '../src/linux-credentials.mjs';

const target = {
  host: 'win.example.test', serverName: 'win_01', port: 5986, useSsl: true,
  auth: 'Negotiate', credentialPath: 'dsh:Test_1.A',
};
const input = { profileName: 'Test_1.A', userName: 'fixture-user', password: '  fixture-value  ' };

// Воспроизводим семантику modifyRecord: undefined означает сохранение исходной записи.
function fixture() {
  const records = new Map();
  const credentials = {
    readRecord: async key => records.get(key),
    listRecords: async () => Array.from(records, ([key, record]) => ({ key, kind: record.kind })),
    async modifyRecord(key, change) {
      assert.match(key, /^remote-cua-win\/[a-z][a-z0-9-]*$/);
      const next = await change(records.get(key));
      if (next !== undefined) records.set(key, next);
      return records.get(key);
    },
  };
  return { credentials, records };
}

// Вызываем обработчик напрямую. Сетевой fetch и реальный транспорт не нужны.
async function post(handler, action, data = {}) {
  const response = await handler(new Request(`http://localhost${HOST_API_ROUTE}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...data }),
  }));
  const text = await response.text();
  assert.doesNotMatch(text, /fixture-user|fixture-value|"password"/);
  return { code: response.status, ...JSON.parse(text) };
}

test('DSH: привязка всех полей, явная замена и повторное чтение без кеша', async () => {
  const ctx = fixture();
  const saved = await saveLinuxCredential(ctx, { ...target, credentialPath: '' }, input);
  assert.deepEqual(saved, { profile: input.profileName, credentialPath: target.credentialPath });
  for (const patch of [{ host: 'other.example.test' }, { port: 4443 }, { useSsl: false }, { serverName: 'clone' }, { auth: 'NTLM' }]) {
    const changed = { ...target, ...patch };
    await assert.rejects(readLinuxCredential(ctx, changed), /другому подключению|HTTP/);
    await assert.rejects(saveLinuxCredential(ctx, changed, { ...input, replace: true }), /другому подключению|HTTP/);
  }
  await assert.rejects(saveLinuxCredential(ctx, target, input), /Подтвердите/);
  assert.deepEqual(await readLinuxCredential(ctx, target), { username: input.userName, password: input.password });
  await saveLinuxCredential(ctx, target, { ...input, replace: true, password: 'rotated-fixture' });
  assert.equal((await readLinuxCredential(ctx, target)).password, 'rotated-fixture');
  await assert.rejects(readLinuxCredential(ctx, { ...target, credentialPath: 'dsh:test_1.a' }), /не найден/);
});

test('SSO не требует хранилища; отключение TLS, XML, HTTP с паролем и неверные профили отклоняются', async () => {
  const sso = { ...target, auth: 'Kerberos', useSsl: false, credentialPath: '', port: 5985 };
  assert.deepEqual(await readLinuxCredential({}, sso), {});
  assert.deepEqual(await readLinuxCredential({}, { ...sso, useSsl: true }), {});
  await assert.rejects(saveLinuxCredential({}, sso, input), /HTTP/);
  for (const patch of [
    { skipCaCheck: true }, { skipCnCheck: true }, { auth: 'Basic' }, { auth: 'Default' },
    { auth: 'NTLM', useSsl: false }, { auth: 'Kerberos', useSsl: false }, { credentialPath: '' },
    { credentialPath: 'profile.xml' }, { credentialPath: 'dsh:../file' }, { credentialPath: `dsh:${'a'.repeat(65)}` },
  ]) {
    await assert.rejects(readLinuxCredential({}, { ...target, ...patch }), err => !/хранилищ/.test(err.message));
  }
  for (const patch of [{ profileName: '../other' }, { password: '  ' }, { userName: '' }]) {
    await assert.rejects(saveLinuxCredential({}, target, { ...input, ...patch }), /профиля|пароль/);
  }
  await assert.rejects(readLinuxCredential({}, target), /хранилищ/);
});

test('Список ограничен профилями плагина, ошибочные записи и диагностика хранилища не раскрывают данные', async () => {
  const ctx = fixture();
  const saved = await saveLinuxCredential(ctx, target, input);
  const [record] = ctx.records.values();
  record.payload.password = '';
  await assert.rejects(readLinuxCredential(ctx, target), /повреждён/);
  ctx.records.set('other/p-61', { kind: 'grant' });
  ctx.records.set('remote-cua-win/p-62', { kind: 'api-key' });
  ctx.records.set('remote-cua-win/p-636', { kind: 'grant' });
  const fail = async () => { throw new Error(input.password); };
  ctx.credentials.readRecord = fail;
  assert.deepEqual(await linuxCredentialState(ctx), { credentials: [saved], canSaveCredential: true });
  ctx.credentials.modifyRecord = fail;
  await assert.rejects(readLinuxCredential(ctx, target), /^Error: Не удалось прочитать профиль из хранилища DSH\.$/);
  await assert.rejects(saveLinuxCredential(ctx, target, input), /^Error: Не удалось записать профиль в хранилище DSH\.$/);
  ctx.credentials.listRecords = fail;
  assert.deepEqual(await linuxCredentialState(ctx), { credentials: [], canSaveCredential: false });
});

test('Host API: Linux использует только DSH, не передаёт пароль в настройки, отклоняет другую цель', async () => {
  const { credentials } = fixture();
  const entry = { id: 'remote-cua-win', options: { id: 'remote-cua-win', config: target } };
  let edits = 0;
  let connections = 0;
  const configEditor = {
    entries: () => [entry],
    editRow: async (_, change) => { entry.options.config = change(); edits++; },
  };
  const ctx = { get: key => ({ credentials, configEditor })[key] };
  const handler = createHostApiHandler(ctx, {}, {
    platform: 'linux', env: {}, saveCredentialFn: () => assert.fail('DPAPI на Linux'),
    createTransport: (endpoint, { getCredential }) => ({
      async queryStatus() {
        assert.equal(endpoint.password, undefined);
        const credential = await getCredential();
        assert.deepEqual(credential, endpoint.credentialPath ? { username: input.userName, password: input.password } : {});
        connections++;
        return { ok: true, sessionId: 1 };
      },
    }),
  });
  const saved = await post(handler, 'saveCredential', { ...input, hostConfig: { ...target, credentialPath: '' } });
  assert.equal(saved.credentialPath, target.credentialPath);
  const state = await post(handler, 'state');
  assert.equal(state.platform, 'linux');
  assert.equal(state.credentialsDir, '');
  assert.equal(state.config.hosts[0].credentialExists, true);
  assert.equal(state.credentials[0].credentialPath, target.credentialPath);
  assert.equal((await post(handler, 'saveConfig', { hosts: [{ ...target, ...input }] })).code, 200);
  assert.doesNotMatch(JSON.stringify(entry.options.config), /fixture-user|fixture-value|"password"/);
  assert.equal((await post(handler, 'testHost', { hostConfig: target })).status.sessionId, 1);
  const sso = { ...target, auth: 'Kerberos', credentialPath: '', useSsl: false, port: 5985 };
  assert.equal((await post(handler, 'testHost', { hostConfig: sso })).code, 200);
  for (const patch of [{ host: 'other.example.test' }, { skipCaCheck: true }, { useSsl: false }, { credentialPath: 'file.xml' }]) {
    const hostConfig = { ...target, ...patch };
    assert.equal((await post(handler, 'testHost', { hostConfig })).ok, false);
    assert.equal((await post(handler, 'saveConfig', { hosts: [hostConfig] })).code, 400);
  }
  assert.equal(edits, 1);
  assert.equal(connections, 2);
});

test('На Windows ссылка DSH не попадает в транспорт WinRM и XML', async () => {
  const handler = createHostApiHandler({}, {}, {
    platform: 'win32', env: {}, createTransport: () => assert.fail('Вызов транспорта Windows'),
  });
  assert.equal((await post(handler, 'testHost', { hostConfig: target })).code, 400);
});

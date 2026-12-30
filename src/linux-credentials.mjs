// Реквизиты Linux живут только в записях DSH. В конфигурации остаётся ссылка dsh:имя.
import { validateLinuxTarget } from './config.mjs';

const PREFIX = 'remote-cua-win/p-';
const PROFILE = /^[A-Za-z0-9_.-]{1,64}$/;

// Для Cordis без обязательного inject нужен опциональный доступ к тому же сервису.
function store(ctx) {
  return ctx?.get?.('credentials') ?? ctx?.credentials;
}

// Сегменты CredentialKey допускают только [a-z][a-z0-9-]*; hex сохраняет регистр имени.
function profileKey(profile) {
  if (typeof profile !== 'string' || !PROFILE.test(profile)) {
    throw new Error('Имя профиля DSH должно содержать 1–64 символа [A-Za-z0-9_.-].');
  }
  return PREFIX + Buffer.from(profile).toString('hex');
}

// Проверяем именно конечную конфигурацию, включая режим аутентификации и TLS.
function bindingFor(target) {
  validateLinuxTarget(target);
  const { host, port, useSsl, serverName, auth } = target;
  return JSON.stringify([host, port, useSsl, serverName, auth]);
}

// В панель передаём только имена своих профилей, не читая содержимое записей.
export async function linuxCredentialState(ctx) {
  try {
    const service = store(ctx);
    const canSaveCredential = typeof service?.modifyRecord === 'function' && typeof service?.readRecord === 'function';
    const credentials = [];
    if (typeof service?.listRecords === 'function') {
      for (const { key, kind } of await service.listRecords()) {
        if (kind !== 'grant' || !key.startsWith(PREFIX)) continue;
        const profile = Buffer.from(key.slice(PREFIX.length), 'hex').toString();
        if (PROFILE.test(profile) && key === profileKey(profile)) {
          credentials.push({ profile, credentialPath: `dsh:${profile}` });
        }
      }
    }
    return { credentials: credentials.sort((a, b) => a.profile.localeCompare(b.profile)), canSaveCredential };
  } catch {
    // Сбой списка не должен лишать пользователя доступа к настройкам и Kerberos SSO.
    return { credentials: [], canSaveCredential: false };
  }
}

// Нельзя менять привязку существующего профиля даже при подтверждённой замене пароля.
export async function saveLinuxCredential(ctx, target, { profileName, userName, password, replace }) {
  const profile = typeof profileName === 'string' ? profileName.trim() : '';
  const key = profileKey(profile);
  const credentialPath = `dsh:${profile}`;
  const binding = bindingFor({ ...target, credentialPath });
  const username = typeof userName === 'string' ? userName.trim() : '';
  if (!username || typeof password !== 'string' || !password.trim()) {
    throw new Error('Укажите пользователя и непустой пароль.');
  }
  let conflict;
  try {
    await store(ctx).modifyRecord(key, async (current) => {
      if (current && (current.kind !== 'grant' || current.payload?.binding !== binding)) {
        conflict = 'Профиль DSH привязан к другому подключению. Укажите новое имя.';
      } else if (current && replace !== true) {
        conflict = 'Профиль DSH уже существует. Подтвердите замену или укажите другое имя.';
      }
      if (conflict) return undefined;
      return { kind: 'grant', payload: { binding, username, password } };
    });
  } catch {
    throw new Error('Не удалось записать профиль в хранилище DSH.');
  }
  if (conflict) throw new Error(conflict);
  return { profile, credentialPath };
}

// Читаем заново при каждом подключении. Отсутствие профиля не заменяется неявным SSO.
export async function readLinuxCredential(ctx, target) {
  const binding = bindingFor(target);
  if (!target.credentialPath) return {};
  const key = profileKey(target.credentialPath.slice('dsh:'.length));
  let record;
  try {
    record = await store(ctx).readRecord(key);
  } catch {
    throw new Error('Не удалось прочитать профиль из хранилища DSH.');
  }
  if (record?.kind !== 'grant' || record.payload?.binding !== binding) {
    throw new Error('Профиль DSH не найден или привязан к другому подключению.');
  }
  const { username, password } = record.payload;
  if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password.trim()) {
    throw new Error('Профиль DSH повреждён. Сохраните реквизиты заново.');
  }
  return { username, password };
}

// Реквизиты Linux живут в записях DSH (dsh:имя) либо временно в ОЗУ процесса по таймеру (ram).
import { RAM_CREDENTIAL_MARKER, validateLinuxTarget } from './config.mjs';

const PREFIX = 'remote-cua-win/p-';
const PROFILE = /^[A-Za-z0-9_.-]{1,64}$/;

export const MIN_RAM_TTL_MINUTES = 1;
export const MAX_RAM_TTL_MINUTES = 480;
export const DEFAULT_RAM_TTL_MINUTES = 60;

const ramSessions = new Map();
const ramHistory = new Map();
const ramListeners = new Map();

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

function notifyRamCleared(serverName, reason) {
  const listeners = ramListeners.get(serverName);
  if (!listeners) return;
  for (const fn of [...listeners]) {
    try {
      fn(reason);
    } catch {
      // Ошибка обработчика не должна мешать очистке остальных подписок.
    }
  }
}

// Подписка на завершение/истечение временной сессии для немедленного закрытия активных туннелей.
export function onRamCredentialCleared(serverName, listener) {
  const key = String(serverName ?? '').trim();
  if (!key || typeof listener !== 'function') return () => {};
  let set = ramListeners.get(key);
  if (!set) {
    set = new Set();
    ramListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) ramListeners.delete(key);
  };
}

// Затирает пароль в ОЗУ нулями и уведомляет активные туннели о завершении сессии.
export function clearRamCredential(serverName, reason = 'manual', now = Date.now) {
  const key = String(serverName ?? '').trim();
  if (!key) return false;
  const entry = ramSessions.get(key);
  if (entry) {
    clearTimeout(entry.timer);
    entry.passwordBuf.fill(0);
    ramSessions.delete(key);
  }
  if (entry || reason === 'auth_failed') {
    ramHistory.set(key, { reason, closedAt: now() });
  }
  if (entry || reason === 'auth_failed' || reason === 'manual') {
    notifyRamCleared(key, reason);
  }
  return Boolean(entry);
}

// Возвращает только метаданные таймера без имени пользователя и пароля.
export function getRamCredentialState(target, now = Date.now) {
  if (!target || target.credentialPath !== RAM_CREDENTIAL_MARKER) return null;
  const key = String(target.serverName ?? '').trim();
  const entry = ramSessions.get(key);
  if (entry) {
    let expectedBinding = '';
    try {
      expectedBinding = bindingFor(target);
    } catch {
      expectedBinding = '';
    }
    const currentMs = now();
    if (!expectedBinding || entry.binding !== expectedBinding) {
      clearRamCredential(key, 'config_changed', now);
    } else if (currentMs >= entry.expiresAt) {
      clearRamCredential(key, 'expired', now);
    } else {
      return {
        active: true,
        expiresAt: entry.expiresAt,
        remainingSec: Math.max(1, Math.ceil((entry.expiresAt - currentMs) / 1000)),
        ttlMinutes: entry.ttlMinutes,
      };
    }
  }
  const hist = ramHistory.get(key);
  return {
    active: false,
    lastReason: hist?.reason ?? null,
    closedAt: hist?.closedAt ?? null,
  };
}

// Открывает проверенную временную сессию только в оперативной памяти процесса DSH.
export function openRamCredential(target, { userName, password, ttlMinutes = DEFAULT_RAM_TTL_MINUTES } = {}, now = Date.now) {
  if (!target || target.credentialPath !== RAM_CREDENTIAL_MARKER) {
    throw new Error('Включите режим временной сессии в ОЗУ (ram) для этого хоста.');
  }
  const binding = bindingFor(target);
  const username = typeof userName === 'string' ? userName.trim() : '';
  if (!username || typeof password !== 'string' || !password.trim()) {
    throw new Error('Укажите пользователя и непустой пароль.');
  }
  const ttl = Number(ttlMinutes);
  if (!Number.isInteger(ttl) || ttl < MIN_RAM_TTL_MINUTES || ttl > MAX_RAM_TTL_MINUTES) {
    throw new Error(`Срок временной сессии должен быть целым числом от ${MIN_RAM_TTL_MINUTES} до ${MAX_RAM_TTL_MINUTES} минут.`);
  }
  const key = target.serverName;
  const prev = ramSessions.get(key);
  if (prev) {
    clearTimeout(prev.timer);
    prev.passwordBuf.fill(0);
    ramSessions.delete(key);
    notifyRamCleared(key, 'replaced');
  }
  const passwordBuf = Buffer.from(password, 'utf8');
  const durationMs = ttl * 60_000;
  const expiresAt = now() + durationMs;
  const timer = setTimeout(() => {
    clearRamCredential(key, 'expired', now);
  }, durationMs);
  timer.unref?.();

  ramHistory.delete(key);
  ramSessions.set(key, {
    binding,
    username,
    passwordBuf,
    expiresAt,
    ttlMinutes: ttl,
    timer,
  });
  return getRamCredentialState(target, now);
}

// При изменении или удалении хоста в настройках очищает несовпадающие сессии в ОЗУ.
export function syncRamCredentialsWithTargets(targets = [], now = Date.now) {
  const validBindings = new Map();
  for (const target of targets) {
    if (target?.credentialPath === RAM_CREDENTIAL_MARKER) {
      try {
        validBindings.set(target.serverName, bindingFor(target));
      } catch {
        // Невалидная цель не может удерживать активную сессию в ОЗУ.
      }
    }
  }
  for (const [serverName, entry] of [...ramSessions.entries()]) {
    if (validBindings.get(serverName) !== entry.binding) {
      clearRamCredential(serverName, 'config_changed', now);
    }
  }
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

// Читаем заново при каждом подключении. Отсутствие профиля или истечение сессии в ОЗУ не заменяются неявным SSO.
export async function readLinuxCredential(ctx, target, now = Date.now) {
  const binding = bindingFor(target);
  if (!target.credentialPath) return {};
  if (target.credentialPath === RAM_CREDENTIAL_MARKER) {
    const entry = ramSessions.get(target.serverName);
    if (!entry || now() >= entry.expiresAt) {
      if (entry) clearRamCredential(target.serverName, 'expired', now);
      throw new Error('Временная сессия в ОЗУ не открыта или истекла. Откройте сессию в настройках плагина.');
    }
    if (entry.binding !== binding) {
      clearRamCredential(target.serverName, 'config_changed', now);
      throw new Error('Параметры подключения изменились; временная сессия в ОЗУ сброшена.');
    }
    return { username: entry.username, password: entry.passwordBuf.toString('utf8') };
  }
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

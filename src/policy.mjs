// Политика согласия на доступ к приложениям и журнал аудита без сохранения секретов и скриншотов.

import fs from 'node:fs';
import path from 'node:path';

/**
 * Нормализует имя приложения для регистронезависимого сопоставления в политиках.
 */
export function normalizeAppKey(name) {
  return String(name ?? '').trim().toLowerCase();
}

/**
 * Извлекает имя приложения из текста MCP elicitation от удалённого `dsh --profile cua-mcp`.
 */
export function extractRequestedAppName(messageText) {
  if (typeof messageText !== 'string') return 'UnknownApplication';
  const match = messageText.match(/capture,\s+and\s+control\s+(.+?)\?(?:\r?\n|$)/i);
  if (match && match[1]) return match[1].trim();
  return messageText.slice(0, 80).trim() || 'UnknownApplication';
}

/**
 * Атомарно записывает JSON-файл через временный файл в том же каталоге.
 */
function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Создаёт менеджер политики согласия и JSONL-аудита для одного целевого сервера.
 */
export function createPolicyManager({ policyPath, auditLogPath }) {
  // Сессионные разрешения действуют только пока жив текущий процесс MCP-моста.
  const sessionAllowedApps = new Set();

  function loadPolicy() {
    try {
      if (fs.existsSync(policyPath)) {
        const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
        return {
          version: 1,
          defaultDecision: parsed.defaultDecision || 'deny_until_granted',
          alwaysAllowed: Array.isArray(parsed.alwaysAllowed) ? parsed.alwaysAllowed : [],
          alwaysDenied: Array.isArray(parsed.alwaysDenied) ? parsed.alwaysDenied : [],
        };
      }
    } catch {
      // Повреждённый файл не должен открывать доступ по умолчанию.
    }
    return {
      version: 1,
      defaultDecision: 'deny_until_granted',
      alwaysAllowed: [],
      alwaysDenied: [],
    };
  }

  function savePolicy(policy) {
    writeJsonAtomic(policyPath, policy);
  }

  function writeAudit(event) {
    if (!auditLogPath) return;
    try {
      fs.mkdirSync(path.dirname(auditLogPath), { recursive: true });
      fs.appendFileSync(
        auditLogPath,
        JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n',
        'utf8'
      );
    } catch {
      // Ошибка записи журнала аудита не должна прерывать работу JSON-RPC.
    }
  }

  function decideElicitation(appName) {
    const key = normalizeAppKey(appName);
    const policy = loadPolicy();

    if (policy.alwaysDenied.some((item) => normalizeAppKey(item) === key)) {
      return { decision: 'Deny', reason: 'always_denied' };
    }
    if (policy.alwaysAllowed.some((item) => normalizeAppKey(item) === key)) {
      return { decision: 'Allow for this session', reason: 'always_allowed' };
    }
    if (sessionAllowedApps.has(key)) {
      return { decision: 'Allow for this session', reason: 'session_allowed' };
    }
    return { decision: 'Deny', reason: 'not_granted_yet' };
  }

  function getSnapshot() {
    const policy = loadPolicy();
    return {
      defaultDecision: policy.defaultDecision,
      sessionAllowed: [...sessionAllowedApps],
      alwaysAllowed: policy.alwaysAllowed,
      alwaysDenied: policy.alwaysDenied,
    };
  }

  function applyAction(action, rawAppName) {
    if (action === 'list') {
      return { ok: true, ...getSnapshot() };
    }

    const appName = String(rawAppName ?? '').trim();
    if (!appName) {
      return {
        ok: false,
        error: 'Для изменения прав доступа необходимо указать параметр appName.',
      };
    }

    const key = normalizeAppKey(appName);
    const policy = loadPolicy();

    switch (action) {
      case 'allow_session':
        sessionAllowedApps.add(key);
        break;
      case 'allow_always':
        sessionAllowedApps.add(key);
        policy.alwaysDenied = policy.alwaysDenied.filter((x) => normalizeAppKey(x) !== key);
        if (!policy.alwaysAllowed.some((x) => normalizeAppKey(x) === key)) {
          policy.alwaysAllowed.push(appName);
        }
        savePolicy(policy);
        break;
      case 'deny_always':
        sessionAllowedApps.delete(key);
        policy.alwaysAllowed = policy.alwaysAllowed.filter((x) => normalizeAppKey(x) !== key);
        if (!policy.alwaysDenied.some((x) => normalizeAppKey(x) === key)) {
          policy.alwaysDenied.push(appName);
        }
        savePolicy(policy);
        break;
      case 'revoke':
        sessionAllowedApps.delete(key);
        policy.alwaysAllowed = policy.alwaysAllowed.filter((x) => normalizeAppKey(x) !== key);
        policy.alwaysDenied = policy.alwaysDenied.filter((x) => normalizeAppKey(x) !== key);
        savePolicy(policy);
        break;
      default:
        return {
          ok: false,
          error: `Неизвестное действие политики: ${action}`,
        };
    }

    writeAudit({ kind: 'policy_change', action, appName });
    return {
      ok: true,
      action,
      appName,
      ...getSnapshot(),
    };
  }

  return {
    decideElicitation,
    getSnapshot,
    applyAction,
    writeAudit,
  };
}

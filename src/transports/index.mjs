// Реестр транспортов до удалённой Windows-машины (WinRM в v1, расширяемый интерфейс под SSH в v2).

import { createWinRmTransport } from './winrm.mjs';
import { createLinuxTransport } from './linux.mjs';

export function createTransport(targetConfig, options = {}) {
  const kind = String(targetConfig?.transport || 'winrm').trim().toLowerCase();
  switch (kind) {
    case 'winrm':
      if (process.platform === 'linux') return createLinuxTransport(targetConfig, options);
      return createWinRmTransport(targetConfig);
    case 'ssh':
      throw new Error(
        'Транспорт "ssh" запланирован для v2; в текущей версии поддерживается только "winrm".'
      );
    default:
      throw new Error(`Неизвестный транспорт "${kind}". Поддерживаемые транспорты: winrm.`);
  }
}

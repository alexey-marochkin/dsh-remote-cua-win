#!/usr/bin/env node
// CLI точка входа standalone MCP stdio-сервера @devos-dsh/dsh-remote-cua-win.

import fs from 'node:fs';
import { parseCliArgs, resolveTargetConfig } from '../src/config.mjs';
import { readPackageVersion, startMcpBridge } from '../src/mcp-bridge.mjs';
import { resolvePowerShell51Path, TUNNEL_SCRIPT_PATH } from '../src/transports/winrm.mjs';
import { resolvePython } from '../src/transports/linux.mjs';

function printHelp() {
  const version = readPackageVersion();
  process.stdout.write(`dsh-remote-cua-mcp v${version} — MCP stdio-сервер удалённого Windows Computer Use

Использование:
  dsh-remote-cua-mcp --host <IP|FQDN> [опции]

Опции:
  --host <host>             Адрес удалённой Windows-машины (или ENV: REMOTE_CUA_HOST)
  --server-name <name>      Имя MCP-сервера в DSH, 1..32 [A-Za-z0-9_-] (по умолчанию: remote_cua)
  --transport <winrm>       Транспорт подключения (в v1: winrm)
  --port <num>              Порт WinRM (по умолчанию 5985 для HTTP или 5986 при --ssl)
  --ssl                     Использовать HTTPS (WinRM over TLS)
  --skip-ca-check           Пропустить проверку CA сертификата при WinRM HTTPS
  --skip-cn-check           Пропустить проверку CN имени хоста при WinRM HTTPS
  --auth <mode>             Windows: Negotiate | Kerberos | Basic | Credssp | Default. Linux CLI: Kerberos SSO
  --cred <path>             Путь к DPAPI XML-файлу учётных данных (пусто = Kerberos/Negotiate SSO)
  --pipe-prefix <prefix>    Префикс Named Pipe на удалённом хосте (по умолчанию: devos-remote-cua)
  --task-name <name>        Имя задачи Планировщика на хосте (по умолчанию: DevOS-RemoteCua-SessionHost)
  --policy <path>           Путь к JSON-файлу политики согласия
  --audit-log <path>        Путь к JSONL-журналу аудита
  --startup-timeout <ms>    Таймаут инициализации туннеля в мс (по умолчанию: 30000)
  --tool-timeout <ms>       Таймаут вызова инструмента в мс (по умолчанию: 300000)
  --self-test               Проверить локальную конфигурацию и пути без подключения к хосту
  --version, -v             Показать версию
  --help, -h                Показать эту справку
`);
}

function main() {
  const { options, flags } = parseCliArgs(process.argv.slice(2));

  if (flags.help) {
    printHelp();
    return;
  }

  if (flags.version) {
    process.stdout.write(`${readPackageVersion()}\n`);
    return;
  }

  const targetConfig = resolveTargetConfig(options, process.env);

  if (flags.selfTest) {
    const psExe = resolvePowerShell51Path();
    const report = {
      ok: true,
      version: readPackageVersion(),
      platform: process.platform,
      nodeVersion: process.version,
      ...(process.platform === 'linux' ? { pythonExists: fs.existsSync(resolvePython()) } : {}),
      powerShell51Exists: process.platform === 'win32' ? fs.existsSync(psExe) : false,
      tunnelScriptExists: fs.existsSync(TUNNEL_SCRIPT_PATH),
      targetConfig,
    };
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return;
  }

  startMcpBridge(targetConfig);
}

main();

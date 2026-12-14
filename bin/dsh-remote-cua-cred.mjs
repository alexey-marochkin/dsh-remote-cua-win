#!/usr/bin/env node
// CLI утилита управления Windows DPAPI учётными данными для @devos-dsh/dsh-remote-cua-win.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePowerShell51Path } from '../src/transports/winrm.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANAGE_CRED_SCRIPT = path.resolve(__dirname, '..', 'scripts', 'manage-credential.ps1');

function printHelp() {
  process.stdout.write(`dsh-remote-cua-cred — управление DPAPI-учётными данными WinRM для @devos-dsh/dsh-remote-cua-win

Использование:
  dsh-remote-cua-cred save --name <profile> [--user <DOMAIN\\user>] [--out <path>]
  dsh-remote-cua-cred list
  dsh-remote-cua-cred test --host <IP|FQDN> [--name <profile>] [--port 5985] [--ssl] [--skip-ca-check] [--skip-cn-check] [--auth Negotiate]
  dsh-remote-cua-cred remove --name <profile> [--out <path>]
`);
}

function parseCredArgs(argv) {
  const args = [...argv];
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    return { help: true };
  }

  const command = String(args.shift()).toLowerCase();
  const opts = {
    name: 'default',
    user: '',
    out: '',
    host: '',
    port: '',
    ssl: false,
    skipCaCheck: false,
    skipCnCheck: false,
    auth: 'Negotiate',
  };

  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    if (t === '--help' || t === '-h') return { help: true };
    if (t === '--ssl') { opts.ssl = true; continue; }
    if (t === '--skip-ca-check') { opts.skipCaCheck = true; continue; }
    if (t === '--skip-cn-check') { opts.skipCnCheck = true; continue; }
    if (t === '--name' && i + 1 < args.length) { opts.name = args[++i]; continue; }
    if (t === '--user' && i + 1 < args.length) { opts.user = args[++i]; continue; }
    if (t === '--out' && i + 1 < args.length) { opts.out = args[++i]; continue; }
    if (t === '--host' && i + 1 < args.length) { opts.host = args[++i]; continue; }
    if (t === '--port' && i + 1 < args.length) { opts.port = args[++i]; continue; }
    if (t === '--auth' && i + 1 < args.length) { opts.auth = args[++i]; continue; }
    throw new Error(`Неизвестный или неполный аргумент: ${t}`);
  }

  return { help: false, command, opts };
}

function main() {
  const parsed = parseCredArgs(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    return;
  }

  if (process.platform !== 'win32') {
    throw new Error('Утилита dsh-remote-cua-cred использует Windows DPAPI и работает только на Windows.');
  }

  const psExe = resolvePowerShell51Path();
  if (!fs.existsSync(psExe)) {
    throw new Error(`Не найден Windows PowerShell 5.1: ${psExe}`);
  }

  const actionMap = {
    save: 'Save',
    list: 'List',
    test: 'Test',
    remove: 'Remove',
  };
  const psAction = actionMap[parsed.command];
  if (!psAction) {
    throw new Error(`Неизвестная команда "${parsed.command}". Допустимые: save, list, test, remove.`);
  }

  const psArgs = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-File', MANAGE_CRED_SCRIPT,
    '-Action', psAction,
    '-Name', parsed.opts.name,
    '-Auth', parsed.opts.auth,
  ];
  if (parsed.opts.user) psArgs.push('-UserName', parsed.opts.user);
  if (parsed.opts.out) psArgs.push('-OutPath', parsed.opts.out);
  if (parsed.opts.host) psArgs.push('-TargetHost', parsed.opts.host);
  if (parsed.opts.port) psArgs.push('-Port', parsed.opts.port);
  if (parsed.opts.ssl) psArgs.push('-UseSsl');
  if (parsed.opts.skipCaCheck) psArgs.push('-SkipCaCheck');
  if (parsed.opts.skipCnCheck) psArgs.push('-SkipCnCheck');

  execFileSync(psExe, psArgs, { stdio: 'inherit' });
}

try {
  main();
} catch (err) {
  process.stderr.write(`Ошибка: ${err.message}\n`);
  process.exit(1);
}

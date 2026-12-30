// Единый запускатель модульных тестов для @devos-dsh/dsh-remote-cua-win (работает на Windows и Linux).

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const testFiles = [
  path.join(__dirname, 'hygiene.test.mjs'),
  path.join(__dirname, 'config-policy.test.mjs'),
  path.join(__dirname, 'mcp-bridge.test.mjs'),
  path.join(__dirname, 'host-api-client.test.mjs'),
  path.join(__dirname, 'linux-credentials.test.mjs'),
  path.join(__dirname, 'linux-transport.test.mjs'),
];

const res = spawnSync(process.execPath, ['--test', ...testFiles], {
  stdio: 'inherit',
  cwd: path.resolve(__dirname, '..'),
});

if (res.error) {
  console.error(res.error);
  process.exit(1);
}
process.exit(res.status ?? 1);

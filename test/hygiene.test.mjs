// Проверка целостности пакета, локалей и отсутствия корпоративных упоминаний в репозитории.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const FORBIDDEN_PATTERNS = [
  new RegExp('cis' + '02', 'i'),
  new RegExp('rt' + 'its', 'i'),
  new RegExp('aleksey\\.' + 'marochkin', 'i'),
  new RegExp('cis' + 'admin', 'i'),
  new RegExp('рти' + 'тс', 'i'),
  new RegExp('D:' + '\\\\\\\\work', 'i'),
  new RegExp('D:' + '/work', 'i'),
];

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'host/dist']);

function walkFiles(dir, relBase = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (SKIP_DIRS.has(rel) || SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, rel));
    } else if (entry.isFile()) {
      results.push({ full, rel });
    }
  }
  return results;
}

test('отсутствуют корпоративные строки и приватные пути во всех файлах репозитория', () => {
  const files = walkFiles(ROOT);
  assert.ok(files.length > 10, 'Ожидалось наличие исходных файлов в репозитории');
  for (const { full, rel } of files) {
    if (/\.(png|jpg|jpeg|zip|exe|dll)$/i.test(rel)) continue;
    const content = fs.readFileSync(full, 'utf8');
    for (const rx of FORBIDDEN_PATTERNS) {
      assert.equal(
        rx.test(content),
        false,
        `Найдена запрещённая корпоративная строка ${rx} в файле ${rel}`
      );
    }
  }
});

test('package.json, локали и cordis.patch.yml согласованы', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@devos-dsh/dsh-remote-cua-win');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml');

  for (const binRel of Object.values(pkg.bin)) {
    assert.ok(fs.existsSync(path.join(ROOT, binRel)), `Отсутствует bin-файл ${binRel}`);
  }
  for (const [expKey, expVal] of Object.entries(pkg.exports)) {
    if (expVal.includes('*')) continue;
    assert.ok(fs.existsSync(path.join(ROOT, expVal)), `Отсутствует export ${expKey} -> ${expVal}`);
  }
  for (const pattern of pkg.files) {
    if (pattern.includes('*')) continue;
    assert.ok(fs.existsSync(path.join(ROOT, pattern)), `Отсутствует файл поставки ${pattern}`);
  }

  for (const loc of ['locale/ru.json', 'locale/en.json']) {
    const parsed = JSON.parse(fs.readFileSync(path.join(ROOT, loc), 'utf8'));
    assert.ok(parsed.meta?.title?.trim(), `${loc}: отсутствует meta.title`);
    assert.ok(parsed.meta?.description?.trim(), `${loc}: отсутствует meta.description`);
  }

  const patchText = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.match(patchText, /@devos-dsh\/dsh-remote-cua-win/);
});

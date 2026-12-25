import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { configText, fourPoints, generate, key, manuscriptText, type PointFixture, readRegistry, run, runAsync, setup, smallPoints, snapshot, workspace } from './helpers.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

function outputOf(directory: string, result: { stdout: string }): string {
  const path = result.stdout.trim();
  expect(path.startsWith(directory)).toBe(true);
  return readFileSync(path, 'utf8');
}

/** A copy of the file with other bytes and the same text, so that identify analyzes the text, not the file hash. */
function asText(directory: string, path: string): string {
  const target = join(directory, 'suspect-text.md');
  writeFileSync(target, `${readFileSync(path, 'utf8')}\n`);
  return target;
}

function remaining(directory: string): number {
  const result = run(['status', 'book.md'], directory);
  const match = /Осталось: (\d+)/.exec(result.stdout);
  if (!match?.[1]) throw new Error(`No capacity in status output: ${result.stdout}${result.stderr}`);
  return Number(match[1]);
}

test('help and version work without a TTY', () => {
  const help = run(['--help'], process.cwd());
  expect(help.status).toBe(0);
  expect(help.stdout).toContain('tx-retrace generate ФАЙЛ.md');
  expect(run(['--version'], process.cwd()).stdout.trim()).toBe(manifest.version);
});

test('the built entry point is executable', () => {
  const cli = new URL('../dist/src/cli.js', import.meta.url);
  if (process.platform !== 'win32') expect(statSync(cli).mode & 0o111).not.toBe(0);
  expect(readFileSync(cli, 'utf8').startsWith('#!/usr/bin/env node\n')).toBe(true);
});

test('unknown commands and options stop before any work', (t) => {
  const directory = workspace(t);
  setup(directory);
  expect(run(['make'], directory).stderr).toContain('Неизвестная команда');
  expect(run(['generate', 'book.md', '--force'], directory).stderr).toContain('Неизвестный параметр для generate: --force');
  expect(run(['generate', 'book.md', '--recipient', 'x', '--recipient', 'y', '--yes'], directory).stderr).toContain('повторно');
  expect(run(['generate', 'book.md', '--yes'], directory).stderr).toContain('--recipient');
  const noTty = run(['generate', 'book.md', '--recipient', 'x'], directory);
  expect(noTty.status).toBe(1);
  expect(noTty.stderr).toContain('TTY');
  expect(readdirSync(directory).sort()).toEqual(['book.md', 'retrace.yml']);
});

test('E2E-01 generation makes a correct Markdown copy and a registry record', (t) => {
  const directory = workspace(t);
  setup(directory);
  const result = generate(directory, 'reader-17', ['--book-version', '1.2.0']);
  expect(result.status, result.stderr).toBe(0);
  const output = outputOf(directory, result);
  expect(output).not.toContain('retrace');
  expect(output).toContain('This copy is for reader-17 only.');
  const registry = readRegistry(directory);
  expect(registry.copies).toHaveLength(1);
  const [copy] = registry.copies;
  expect(copy).toMatchObject({ recipient: 'reader-17', bookVersion: '1.2.0', status: 'issued' });
  expect(copy?.outputHash).toBe(createHash('sha256').update(readFileSync(result.stdout.trim())).digest('hex'));
  expect(copy?.sourceHash).toBe(
    createHash('sha256')
      .update(readFileSync(join(directory, 'book.md')))
      .digest('hex')
  );
  for (const entry of copy?.fingerprint ?? []) expect(output).toContain(entry.text);
  // The copy differs from the original at least at one control point.
  expect(copy?.fingerprint.some((entry) => !fourPoints.some((point) => point.original === entry.text))).toBe(true);
  // Windows has no POSIX permission bits. There, the registry gets the access list of its directory.
  if (process.platform !== 'win32') expect(statSync(join(directory, 'retrace-registry.json')).mode & 0o077).toBe(0);
  expect(existsSync(join(directory, 'retrace-registry.json.lock'))).toBe(false);
});

test('E2E-02 a second run for the same recipient makes a new copy with a new fingerprint', (t) => {
  const directory = workspace(t);
  setup(directory);
  const first = generate(directory, 'reader-17');
  const second = generate(directory, 'reader-17');
  expect(first.status).toBe(0);
  expect(second.status).toBe(0);
  expect(first.stdout).not.toBe(second.stdout);
  const copies = readRegistry(directory).copies;
  expect(copies).toHaveLength(2);
  expect(key(copies[0] ?? copies[1]!)).not.toBe(key(copies[1]!));
});

test('E2E-03, E2E-04, E2E-05 all combinations, no repeats, then exhaustion without changes', (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  // 2 × 3 × 2 = 12 combinations, one reserved for the original text.
  expect(remaining(directory)).toBe(11);
  const status = run(['status', 'book.md'], directory).stdout;
  expect(status).toContain('Сочетаний всего: 12');
  expect(status).toContain('Зарезервировано (исходный текст): 1');
  for (let i = 0; i < 11; i++) expect(generate(directory, `reader-${i}`).status).toBe(0);
  const copies = readRegistry(directory).copies;
  expect(new Set(copies.map(key)).size).toBe(11);
  const original = smallPoints.map((point) => `${point.id}=${point.original}`).join('|');
  expect(copies.map(key)).not.toContain(original);
  expect(remaining(directory)).toBe(0);
  const before = snapshot(directory);
  const exhausted = generate(directory, 'one-more');
  expect(exhausted.status).toBe(1);
  expect(exhausted.stderr).toContain('Свободных сочетаний нет');
  expect(exhausted.stderr).toContain('Добавьте новые вариации');
  expect(snapshot(directory)).toEqual(before);
});

test('E2E-06 a new variation order in YAML does not free used fingerprints', (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  for (let i = 0; i < 5; i++) expect(generate(directory, `first-${i}`).status).toBe(0);
  const reversed: PointFixture[] = smallPoints.map((point) => ({ ...point, texts: [...point.texts].reverse() }));
  writeFileSync(join(directory, 'retrace.yml'), configText([...reversed].reverse()));
  expect(remaining(directory)).toBe(6);
  for (let i = 0; i < 6; i++) expect(generate(directory, `second-${i}`).status).toBe(0);
  expect(generate(directory, 'extra').status).toBe(1);
  expect(new Set(readRegistry(directory).copies.map(key)).size).toBe(11);
});

test('E2E-07 a new book version keeps the history and its fingerprints', (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  expect(generate(directory, 'r1', ['--book-version', '1.0.0']).status).toBe(0);
  writeFileSync(join(directory, 'book.md'), manuscriptText(smallPoints).replace('The end.', 'The end of version two.'));
  expect(generate(directory, 'r2', ['--book-version', '2.0.0']).status).toBe(0);
  const copies = readRegistry(directory).copies;
  expect(copies.map((copy) => copy.bookVersion)).toEqual(['1.0.0', '2.0.0']);
  expect(copies[0]?.sourceHash).not.toBe(copies[1]?.sourceHash);
  expect(key(copies[0]!)).not.toBe(key(copies[1]!));
  expect(remaining(directory)).toBe(9);
});

test('E2E-08 new variations increase the capacity', (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  for (let i = 0; i < 3; i++) expect(generate(directory, `r${i}`).status).toBe(0);
  expect(remaining(directory)).toBe(8);
  const more = smallPoints.map((point) => (point.id === 'a' ? { ...point, texts: [...point.texts, 'The kettle hissed on the stove.'] } : point));
  writeFileSync(join(directory, 'retrace.yml'), configText(more));
  // 3 × 3 × 2 = 18 combinations, 1 reserved, 3 used.
  expect(remaining(directory)).toBe(14);
});

test('E2E-09 identify finds the correct registry record', (t) => {
  const directory = workspace(t);
  setup(directory);
  const results = ['r1', 'r2', 'r3'].map((name) => generate(directory, name, ['--book-version', '1.2.0']));
  const target = results[1]?.stdout.trim() ?? '';
  const copy = readRegistry(directory).copies[1];
  const result = run(['identify', asText(directory, target)], directory);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Найдено уникальное соответствие.');
  expect(result.stdout).toContain(`Экземпляр: ${copy?.copyId ?? ''}`);
  expect(result.stdout).toContain('Получатель: r2');
  expect(result.stdout).toContain('Версия произведения: 1.2.0');
  expect(result.stdout).toContain('Совпадений: 4 из 4');
  expect(result.stdout).toContain('Противоречий: 0');
});

test('E2E-10 damaged control points give a partial match', (t) => {
  const directory = workspace(t);
  setup(directory);
  const target = generate(directory, 'r1').stdout.trim();
  const copy = readRegistry(directory).copies[0];
  let text = readFileSync(target, 'utf8');
  for (const entry of copy?.fingerprint.slice(0, 2) ?? []) text = text.replace(entry.text, 'An edited sentence.');
  writeFileSync(join(directory, 'suspect.md'), text);
  const result = run(['identify', 'suspect.md'], directory);
  expect(result.stdout).toContain('Найдено частичное соответствие');
  expect(result.stdout).toContain('Совпадений: 2 из 4');
  expect(result.stdout).toContain('не найдено');
  expect(result.stdout).not.toContain('уникальное');
});

test('E2E-11 equal evidence for two copies is not an identification', (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  for (let i = 0; i < 11; i++) generate(directory, `r${i}`);
  const copies = readRegistry(directory).copies;
  // Find two copies that differ at exactly one control point, and remove that point from one copy.
  let pair: [number, number, string] | undefined;
  for (let i = 0; i < copies.length && !pair; i++) {
    for (let j = i + 1; j < copies.length && !pair; j++) {
      const differences = copies[i]!.fingerprint.filter((entry, index) => entry.text !== copies[j]!.fingerprint[index]?.text);
      if (differences.length === 1 && differences[0]) pair = [i, j, differences[0].text];
    }
  }
  if (!pair) throw new Error('No pair with one difference');
  const [i, , text] = pair;
  const source = readFileSync(join(directory, copies[i]!.output), 'utf8');
  writeFileSync(join(directory, 'suspect.md'), source.replace(text, ''));
  const result = run(['identify', 'suspect.md'], directory);
  expect(result.stdout).toContain('Текст соответствует нескольким экземплярам');
  expect(result.stdout).not.toContain('уникальное');
});

test('E2E-12 typographic processing keeps the fingerprint identifiable', (t) => {
  const directory = workspace(t);
  setup(directory, [
    { id: '1', original: 'She said: "No." - and left.', texts: ['She said: "Never." - and left.', 'She said: "Not now." - and left.'] },
    { id: '2', original: "It's late... very late.", texts: ["It's dark... very dark.", "It's cold... very cold."] }
  ]);
  const target = generate(directory, 'r1').stdout.trim();
  const typeset = readFileSync(target, 'utf8')
    .replace(/"([^"]*)"/g, '\u00AB$1\u00BB')
    .replace(/ - /g, '\u00A0\u2014 ')
    .replace(/'/g, '\u2019')
    .replace(/\.\.\./g, '\u2026')
    .replace(/(\w) (\w)/g, '$1\n$2')
    .normalize('NFD');
  writeFileSync(join(directory, 'typeset.md'), typeset);
  const result = run(['identify', 'typeset.md'], directory);
  expect(result.stdout).toContain('Найдено уникальное соответствие.');
});

test('E2E-13 clean removes the markup and keeps the original text', (t) => {
  const directory = workspace(t);
  setup(directory);
  const before = snapshot(directory);
  const result = run(['clean', 'book.md', '--yes'], directory);
  expect(result.status, result.stderr).toBe(0);
  const output = readFileSync(join(directory, 'book-clean.md'), 'utf8');
  expect(output).not.toContain('retrace');
  for (const point of fourPoints) expect(output).toContain(point.original);
  expect(output).toBe(manuscriptText(fourPoints).replace(/<!-- retrace:[^>]*-->/g, ''));
  expect(readFileSync(join(directory, 'book.md'), 'utf8')).toBe(before['book.md']);
  expect(existsSync(join(directory, 'retrace-registry.json'))).toBe(false);
  // No overwrite.
  expect(run(['clean', 'book.md', '--yes'], directory).stderr).toContain('уже существует');
});

test('E2E-14 the notice gets the recipient, with markup characters escaped', (t) => {
  const directory = workspace(t);
  setup(directory);
  const output = outputOf(directory, generate(directory, 'Reader One <one@example.com>'));
  expect(output).toContain('This copy is for Reader One \\<one@example.com\\> only.');
  const tricky = outputOf(directory, generate(directory, '<!-- retrace:notice --> [x](y)'));
  expect(tricky).not.toContain('<!--');
  expect(tricky).toContain('\\[x\\](y)');
});

test('E2E-15 malformed markup stops the generation', (t) => {
  const directory = workspace(t);
  setup(directory);
  const good = manuscriptText(fourPoints);
  const cases = [
    good.replace('<!-- retrace:ct:2:end -->', ''),
    good.replace('<!-- retrace:ct:2:start -->', '<!-- retrace:ct:1:start -->'),
    good.replace('<!-- retrace:ct:2:end -->', '<!-- retrace:ct:3:start -->x<!-- retrace:ct:3:end --><!-- retrace:ct:2:end -->'),
    good.replace('<!-- retrace:ct:4:start -->It got dark outside.<!-- retrace:ct:4:end -->', ''),
    good.replace(/<!-- retrace:ct:[^>]*-->/g, ''),
    `${good}\n<!-- retrace:ct:5:start -->Extra.<!-- retrace:ct:5:end -->\n`
  ];
  for (const text of cases) {
    writeFileSync(join(directory, 'book.md'), text);
    const before = snapshot(directory);
    const result = generate(directory, 'r1');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Ошибка');
    expect(snapshot(directory)).toEqual(before);
  }
});

test('E2E-16 an invalid configuration stops the generation', (t) => {
  const directory = workspace(t);
  setup(directory);
  const cases = [
    'schemaVersion: 1\ncontrolPoints: {\n',
    configText(fourPoints).replace('schemaVersion: 1', 'schemaVersion: 3'),
    configText(fourPoints).replace('"She crossed her arms."', '"She shook her head."'),
    configText(fourPoints).replace('"She crossed her arms."', '"She looked at him gloomily."'),
    configText(fourPoints.slice(0, 3)),
    configText(fourPoints).replace('"She crossed her arms."', '"<!-- retrace:ct:9:start -->"')
  ];
  for (const text of cases) {
    writeFileSync(join(directory, 'retrace.yml'), text);
    const before = snapshot(directory);
    const result = generate(directory, 'r1');
    expect(result.status).toBe(1);
    expect(snapshot(directory)).toEqual(before);
  }
});

test('E2E-17 a damaged registry stops the generation and stays unchanged', (t) => {
  const directory = workspace(t);
  setup(directory);
  expect(generate(directory, 'r1').status).toBe(0);
  const path = join(directory, 'retrace-registry.json');
  const damaged = [readFileSync(path, 'utf8').slice(0, 100), readFileSync(path, 'utf8').replace('"issued"', '"lost"'), '{"format":"tx-retrace-registry","schemaVersion":2,"copies":[]}'];
  for (const text of damaged) {
    writeFileSync(path, text);
    const before = snapshot(directory);
    const result = generate(directory, 'r2');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Реестр|реестр/);
    expect(snapshot(directory)).toEqual(before);
    expect(run(['status', 'book.md'], directory).status).toBe(1);
  }
});

test('E2E-17 a registry link is refused', (t) => {
  if (process.platform === 'win32') return;
  const directory = workspace(t);
  setup(directory);
  expect(generate(directory, 'r1').status).toBe(0);
  symlinkSync(join(directory, 'retrace-registry.json'), join(directory, 'link.json'));
  const result = run(['generate', 'book.md', '--recipient', 'r2', '--registry', 'link.json', '--yes'], directory);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('символической ссылкой');
});

test('an output directory that is a link to a directory is accepted', (t) => {
  if (process.platform === 'win32') return;
  const directory = workspace(t);
  setup(directory);
  mkdirSync(join(directory, 'real'));
  symlinkSync(join(directory, 'real'), join(directory, 'linked'));
  const result = generate(directory, 'r1', ['--output', 'linked/copy.md']);
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(join(directory, 'real', 'copy.md'))).toBe(true);
});

test('a FIFO input is refused without a wait', (t) => {
  if (process.platform === 'win32') return;
  const directory = workspace(t);
  setup(directory);
  if (spawnSync('mkfifo', [join(directory, 'pipe.md')]).status !== 0) return;
  const started = Date.now();
  const result = run(['clean', 'pipe.md', '--yes', '--dry-run'], directory);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('обычным файлом');
  expect(Date.now() - started).toBeLessThan(20000);
});

test('E2E-18 dry run changes no file and reserves no combination', (t) => {
  const directory = workspace(t);
  setup(directory);
  const before = snapshot(directory);
  const first = run(['generate', 'book.md', '--recipient', 'r1', '--dry-run', '--yes'], directory);
  expect(first.status, first.stderr).toBe(0);
  expect(first.stderr).toContain('Пробный запуск');
  expect(snapshot(directory)).toEqual(before);
  expect(generate(directory, 'r1').status).toBe(0);
  const after = snapshot(directory);
  expect(run(['generate', 'book.md', '--recipient', 'r2', '--dry-run', '--yes'], directory).status).toBe(0);
  expect(run(['clean', 'book.md', '--dry-run', '--yes'], directory).status).toBe(0);
  expect(snapshot(directory)).toEqual(after);
  expect(remaining(directory)).toBe(254);
});

test('E2E-19 parallel generation gives no repeated combinations', async (t) => {
  const directory = workspace(t);
  setup(directory, smallPoints);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => runAsync(['generate', 'book.md', '--recipient', `p${i}`, '--yes', '--create-registry'], directory)));
  for (const result of results) expect(result.status, result.stderr).toBe(0);
  const copies = readRegistry(directory).copies;
  expect(copies).toHaveLength(8);
  expect(new Set(copies.map(key)).size).toBe(8);
  expect(copies.every((copy) => copy.status === 'issued')).toBe(true);
  expect(readdirSync(directory).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))).toEqual([]);
  // Parallel runs past the capacity: 3 combinations remain, so exactly 3 of 6 runs succeed.
  const more = await Promise.all(Array.from({ length: 6 }, (_, i) => runAsync(['generate', 'book.md', '--recipient', `q${i}`, '--yes'], directory)));
  expect(more.filter((result) => result.status === 0)).toHaveLength(3);
  expect(new Set(readRegistry(directory).copies.map(key)).size).toBe(11);
});

test('E2E-21 old fingerprints stay identifiable after the variations change', (t) => {
  const directory = workspace(t);
  setup(directory);
  const first = generate(directory, 'early-reader').stdout.trim();
  const used = readRegistry(directory).copies[0]?.fingerprint ?? [];
  // Remove each variation that the first copy used, and add new ones.
  const changed = fourPoints.map((point) => ({ ...point, texts: [...point.texts.filter((text) => !used.some((entry) => entry.text === text)), `A new sentence for point ${point.id}.`] }));
  writeFileSync(join(directory, 'retrace.yml'), configText(changed));
  expect(generate(directory, 'late-reader').status).toBe(0);
  const result = run(['identify', asText(directory, first)], directory);
  expect(result.stdout).toContain('Найдено уникальное соответствие.');
  expect(result.stdout).toContain('Получатель: early-reader');
});

test('E2E-22 generation without a notice leaves no marker and no notice', (t) => {
  const directory = workspace(t);
  setup(directory);
  const output = outputOf(directory, generate(directory, 'r1', ['--no-notice']));
  expect(output).not.toContain('retrace');
  expect(output).not.toContain('This copy is for');
  const second = workspace(t);
  setup(second, fourPoints, { notice: null });
  const plain = outputOf(second, generate(second, 'r1'));
  expect(plain).not.toContain('retrace');
  expect(plain).toContain('# Chapter One\n\n\n');
});

test('E2E-23 the source manuscript never changes and is never a target', (t) => {
  const directory = workspace(t);
  setup(directory);
  const source = readFileSync(join(directory, 'book.md'));
  for (const target of ['book.md', './book.md', 'retrace.yml', 'retrace-registry.json']) {
    const result = generate(directory, 'r1', ['--output', target]);
    expect(result.status).toBe(1);
  }
  expect(generate(directory, 'r1').status).toBe(0);
  expect(run(['clean', 'book.md', '--output', 'book.md'], directory).status).toBe(1);
  expect(readFileSync(join(directory, 'book.md'))).toEqual(source);
  const existing = generate(directory, 'r2', ['--output', 'taken.md']);
  expect(existing.status).toBe(0);
  const again = generate(directory, 'r3', ['--output', 'taken.md']);
  expect(again.stderr).toContain('уже существует');
  expect(readRegistry(directory).copies).toHaveLength(2);
});

test('E2E-24 a new control point keeps the earlier fingerprints in account', (t) => {
  const directory = workspace(t);
  const two = smallPoints.slice(0, 2);
  setup(directory, two);
  // 2 × 3 = 6, 1 reserved: 5 copies use all combinations.
  for (let i = 0; i < 5; i++) expect(generate(directory, `old-${i}`).status).toBe(0);
  expect(remaining(directory)).toBe(0);
  setup(directory, smallPoints);
  // 12 combinations: each old copy blocks 2 (any option at the new point), the reserved one blocks 1.
  expect(remaining(directory)).toBe(1);
  expect(generate(directory, 'new-0').status).toBe(0);
  const copies = readRegistry(directory).copies;
  const last = copies.at(-1);
  // The new copy differs from each old copy at a control point that both copies have.
  for (const old of copies.slice(0, 5)) expect(old.fingerprint.some((entry) => last?.fingerprint.find((item) => item.id === entry.id)?.text !== entry.text)).toBe(true);
  expect(generate(directory, 'new-1').status).toBe(1);
});

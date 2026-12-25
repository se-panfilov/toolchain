// SHA-256 of the copy and of its registry record: storage, output, and checks.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type GenerateOptions, hashBlock, runGenerate, type Say } from '@reTrace/flows';
import { canonicalJson, type CopyRecord, emptyRegistry, parseRegistry, recordHashOf, recordHashVersion, serializeRegistry, withRecordHash } from '@reTrace/registry';
import { describe, expect, test } from 'vitest';

import { cli, generate, run, setup, workspace } from './helpers.js';

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');
const hex64 = /^[0-9a-f]{64}$/;
const mismatch = 'хеш записи не совпадает';

type StoredRecord = Record<string, unknown> & { copyId: string; recordHash: string; outputHash: string; recordHashVersion: number; output: string };
type StoredRegistry = { format: string; schemaVersion: number; copies: StoredRecord[] };

const readStored = (path: string): StoredRegistry => JSON.parse(readFileSync(path, 'utf8')) as StoredRegistry;

/** An independent implementation of record hash format 1 for the tests: sorted keys, no whitespace, UTF-8. */
function expectedRecordHash(record: Record<string, unknown>): string {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value !== null && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, sorted((value as Record<string, unknown>)[key])])
      );
    return value;
  };
  const content = Object.fromEntries(Object.entries(record).filter(([key]) => key !== 'recordHash' && key !== 'status'));
  return sha256(Buffer.from(JSON.stringify(sorted(content)), 'utf8'));
}

function blockOf(stderr: string): string[] {
  return stderr.split('\n').filter((line) => /^(Copy ID|Registry entry SHA-256|Markdown SHA-256): /.test(line));
}

const legacy: CopyRecord = {
  copyId: '0a1b2c3d',
  recipient: 'reader-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  bookVersion: '1.0.0',
  sourceHash: 'a'.repeat(64),
  configHash: 'b'.repeat(64),
  outputHash: 'c'.repeat(64),
  output: 'book-reader-1.md',
  status: 'issued',
  fingerprint: [{ id: '1', text: 'Text «with» quotes — and ё.', original: 'Original.', before: 'Before ', after: ' after' }]
};

describe('record hash format', () => {
  test('canonical JSON sorts keys, keeps array order, and does not change strings', () => {
    expect(canonicalJson({ b: [3, 1, 2], a: { d: null, c: 'x\u00e9 "q"\n' } })).toBe('{"a":{"c":"x\u00e9 \\"q\\"\\n","d":null},"b":[3,1,2]}');
    // NFC and NFD forms stay different: the hash covers the strings as stored.
    expect(canonicalJson('e\u0301')).not.toBe(canonicalJson('\u00e9'));
    expect(() => canonicalJson(1.5)).toThrow();
  });

  test('a new record gets a reproducible hash of all fields except recordHash and status', () => {
    const record = withRecordHash(legacy);
    expect(record.recordHashVersion).toBe(recordHashVersion);
    expect(record.recordHash).toMatch(hex64);
    expect(record.recordHash).toBe(expectedRecordHash(record));
    expect(recordHashOf({ ...record, status: 'pending' })).toBe(record.recordHash);
    expect(recordHashOf({ ...record, recordHash: 'f'.repeat(64) })).toBe(record.recordHash);
    expect(recordHashOf({ ...record, outputHash: 'd'.repeat(64) })).not.toBe(record.recordHash);
    expect(() => withRecordHash(record)).toThrow();
  });

  test.each<[string, Partial<CopyRecord>]>([
    ['copy identifier', { copyId: '0a1b2c3e' }],
    ['recipient', { recipient: 'reader-2' }],
    ['book version', { bookVersion: '1.0.1' }],
    ['book version removed', { bookVersion: null }],
    ['creation time', { createdAt: '2026-01-01T00:00:01.000Z' }],
    ['Markdown hash', { outputHash: 'd'.repeat(64) }],
    ['output name', { output: 'other.md' }],
    ['variation text', { fingerprint: [{ ...legacy.fingerprint[0]!, text: 'Text «with» quotes - and ё.' }] }],
    ['context', { fingerprint: [{ ...legacy.fingerprint[0]!, before: 'Before  ' }] }]
  ])('a changed %s does not match the stored hash', (_name, change) => {
    const record = withRecordHash(legacy);
    const text = JSON.stringify({ ...emptyRegistry(), copies: [{ ...record, ...change }] });
    expect(() => parseRegistry(text)).toThrow(mismatch);
  });

  test('a changed recordHash is detected, a changed status is not a change of the record', () => {
    const record = withRecordHash(legacy);
    expect(() => parseRegistry(JSON.stringify({ ...emptyRegistry(), copies: [{ ...record, recordHash: 'f'.repeat(64) }] }))).toThrow(mismatch);
    expect(() => parseRegistry(JSON.stringify({ ...emptyRegistry(), copies: [{ ...record, status: 'pending' }] }))).not.toThrow();
  });

  test.each<[Record<string, unknown>, string]>([
    [{ recordHash: undefined }, 'только вместе'],
    [{ recordHashVersion: undefined }, 'только вместе'],
    [{ recordHashVersion: 2 }, 'неподдерживаемая версия'],
    [{ recordHash: 'F'.repeat(64) }, 'SHA-256']
  ])('rejects invalid hash fields %#', (change, message) => {
    const record: Record<string, unknown> = { ...withRecordHash(legacy), ...change };
    for (const key of Object.keys(change)) if (change[key] === undefined) delete record[key];
    expect(() => parseRegistry(JSON.stringify({ ...emptyRegistry(), copies: [record] }))).toThrow(message);
  });

  test('a record of the earlier schema stays without a hash', () => {
    const registry = parseRegistry(serializeRegistry({ ...emptyRegistry(), copies: [legacy] }));
    expect(registry.copies[0]).toEqual(legacy);
    expect(Object.hasOwn(registry.copies[0]!, 'recordHash')).toBe(false);
  });

  test('the block has three lines with full values', () => {
    expect(hashBlock('8fa73d21', 'a'.repeat(64), 'b'.repeat(64))).toEqual([`Copy ID: 8fa73d21`, `Registry entry SHA-256: ${'a'.repeat(64)}`, `Markdown SHA-256: ${'b'.repeat(64)}`]);
  });
});

describe('generation output', () => {
  test('the registry keeps the three values and the console shows them after the generation', (t) => {
    const directory = workspace(t);
    setup(directory);
    const result = generate(directory, 'reader-17', ['--book-version', '1.2.0']);
    expect(result.status, result.stderr).toBe(0);
    // stdout of --yes keeps only the path of the copy.
    const output = result.stdout.trim();
    expect(result.stdout).toBe(`${output}\n`);
    const [record] = readStored(join(directory, 'retrace-registry.json')).copies;
    if (!record) throw new Error('No record');
    expect(record.status).toBe('issued');
    expect(record.recordHashVersion).toBe(1);
    expect(record.outputHash).toBe(sha256(readFileSync(output)));
    expect(record.recordHash).toBe(expectedRecordHash(record));
    const block = blockOf(result.stderr);
    expect(block).toEqual([`Copy ID: ${record.copyId}`, `Registry entry SHA-256: ${record.recordHash}`, `Markdown SHA-256: ${record.outputHash}`]);
    // The three lines follow each other at the end of the messages.
    expect(result.stderr.trimEnd().endsWith(block.join('\n'))).toBe(true);
    expect(result.stderr).not.toContain('\u001b');
  });

  test('the block lines are plain text', async (t) => {
    const directory = workspace(t);
    setup(directory);
    const lines: [string, string | undefined][] = [];
    const say: Say = (text, tone) => lines.push([text, tone]);
    const options: GenerateOptions = {
      input: join(directory, 'book.md'),
      config: join(directory, 'retrace.yml'),
      registry: join(directory, 'retrace-registry.json'),
      recipient: 'reader-1',
      bookVersion: undefined,
      output: undefined,
      notice: true,
      createRegistry: true,
      allowDisjoint: false,
      dryRun: false,
      yes: true
    };
    await runGenerate(options, undefined, say, () => undefined);
    const block = lines.filter(([text]) => /^(Copy ID|Registry entry SHA-256|Markdown SHA-256): /.test(text));
    expect(block).toHaveLength(3);
    for (const [, tone] of block) expect(tone ?? 'plain').toBe('plain');
  });

  test('more records, other JSON formatting, and another directory keep the record hash', (t) => {
    const directory = workspace(t);
    setup(directory);
    expect(generate(directory, 'r1').status).toBe(0);
    const registryPath = join(directory, 'retrace-registry.json');
    const first = readStored(registryPath).copies[0]!;
    for (const recipient of ['r2', 'r3']) expect(generate(directory, recipient).status).toBe(0);
    const stored = readStored(registryPath);
    expect(stored.copies).toHaveLength(3);
    expect(stored.copies[0]).toEqual(first);
    // Other formatting and key order of the same data.
    const reordered = { copies: stored.copies.map((copy) => Object.fromEntries(Object.entries(copy).reverse())), schemaVersion: stored.schemaVersion, format: stored.format };
    for (const text of [JSON.stringify(stored), JSON.stringify(reordered, null, 4), `${JSON.stringify(stored, null, '\t')}\n\n`]) {
      expect(parseRegistry(text).copies[0]?.recordHash).toBe(first.recordHash);
    }
    // A copy of the registry in another directory.
    const other = join(directory, 'archive', 'private');
    mkdirSync(other, { recursive: true });
    copyFileSync(registryPath, join(other, 'copy.json'));
    const copied = parseRegistry(readFileSync(join(other, 'copy.json'), 'utf8')).copies[0]!;
    expect(copied.recordHash).toBe(first.recordHash);
    expect(recordHashOf(copied)).toBe(first.recordHash);
    expect(run(['status', 'book.md', '--registry', join(other, 'copy.json')], directory).status).toBe(0);
  });

  test('a changed record stops the next command and the registry stays as it is', (t) => {
    const directory = workspace(t);
    setup(directory);
    expect(generate(directory, 'r1').status).toBe(0);
    const registryPath = join(directory, 'retrace-registry.json');
    const stored = readStored(registryPath);
    stored.copies[0]!.recipient = 'someone-else';
    const changed = `${JSON.stringify(stored, null, 2)}\n`;
    writeFileSync(registryPath, changed);
    const status = run(['status', 'book.md'], directory);
    expect(status.status).toBe(1);
    expect(status.stdout).toContain(mismatch);
    const next = generate(directory, 'r2');
    expect(next.status).toBe(1);
    expect(next.stderr).toContain(mismatch);
    expect(blockOf(next.stderr)).toEqual([]);
    expect(readFileSync(registryPath, 'utf8')).toBe(changed);
  });

  test('a record of the earlier schema is kept without a hash when a new copy is added', (t) => {
    const directory = workspace(t);
    setup(directory);
    const registryPath = join(directory, 'retrace-registry.json');
    // A legacy record for control point 1 of the test manuscript, with a text that the configuration does not use.
    const old = { ...legacy, fingerprint: [{ ...legacy.fingerprint[0]!, id: '1', original: 'She looked at him gloomily.' }] };
    writeFileSync(registryPath, serializeRegistry({ ...emptyRegistry(), copies: [old] }));
    const result = run(['generate', 'book.md', '--recipient', 'r1', '--yes'], directory);
    expect(result.status, result.stderr).toBe(0);
    const stored = readStored(registryPath);
    expect(stored.copies[0]).toEqual(old);
    expect(stored.copies[1]?.recordHash).toMatch(hex64);
    expect(run(['status', 'book.md'], directory).stdout).toContain('Записей без хеша');
  });

  test('a dry run writes no record and shows no block', (t) => {
    const directory = workspace(t);
    setup(directory);
    const result = run(['generate', 'book.md', '--recipient', 'r1', '--dry-run', '--yes'], directory);
    expect(result.status, result.stderr).toBe(0);
    expect(blockOf(result.stderr + result.stdout)).toEqual([]);
    expect(run(['status', 'book.md'], directory).stdout).toContain('Записей в реестре: 0');
  });

  test('the hashes need no system tools or Git', (t) => {
    const directory = workspace(t);
    setup(directory);
    // An empty PATH: shasum, sha256sum, openssl, and git cannot be found.
    const result = spawnSync(process.execPath, [cli, 'generate', 'book.md', '--recipient', 'r1', '--yes', '--create-registry'], {
      cwd: directory,
      encoding: 'utf8',
      env: { PATH: '', NO_COLOR: '1', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? '' } : {}) },
      timeout: 120000
    });
    expect(result.status, result.stderr).toBe(0);
    expect(blockOf(result.stderr)).toHaveLength(3);
  });
});

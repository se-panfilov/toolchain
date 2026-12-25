// E2E-20: write failures inside the generation. The file functions are replaced to fail at one step.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type * as Files from '@reTrace/files';
import { acquireLock } from '@reTrace/files';
import { type GenerateOptions, runGenerate } from '@reTrace/flows';
import { beforeEach, expect, test, vi } from 'vitest';

import { key, readRegistry, setup, snapshot, workspace } from './helpers.js';

const failure = vi.hoisted(() => ({ step: '', registryLimit: 0, temporaries: 0 }));

vi.mock('@reTrace/files', async (original) => {
  const actual = await original<typeof Files>();
  return {
    ...actual,
    // A registry limit that a test can lower. The limit of 0 keeps the real value.
    limits: {
      manuscript: actual.limits.manuscript,
      config: actual.limits.config,
      get registry() {
        return failure.registryLimit || actual.limits.registry;
      }
    },
    writeTemporary: (target: string, data: string | Uint8Array, mode: number) => {
      failure.temporaries++;
      return actual.writeTemporary(target, data, mode);
    },
    publishNew: (temporary: string, target: string, label: string) => {
      if (failure.step === 'publish') throw new actual.FileError(`simulated failure for ${label}`);
      actual.publishNew(temporary, target, label);
    },
    replaceAtomic: (target: string, data: string, expectedHash: string, label: string) => {
      if (failure.step === 'registry') throw new actual.FileError('simulated registry failure');
      // The second registry write sets the status to issued. The text then has no pending record.
      if (failure.step === 'issued' && !data.includes('"status": "pending"')) throw new actual.FileError('simulated status failure');
      actual.replaceAtomic(target, data, expectedHash, label);
    }
  };
});

beforeEach(() => {
  failure.step = '';
  failure.registryLimit = 0;
  failure.temporaries = 0;
});

const quiet = (): void => undefined;

function options(directory: string, recipient: string): GenerateOptions {
  return {
    input: join(directory, 'book.md'),
    config: join(directory, 'retrace.yml'),
    registry: join(directory, 'retrace-registry.json'),
    recipient,
    bookVersion: undefined,
    output: undefined,
    notice: true,
    createRegistry: true,
    allowDisjoint: false,
    dryRun: false,
    yes: true
  };
}

test('E2E-20 a failed registry write leaves no copy and no record', async (t) => {
  const directory = workspace(t);
  setup(directory);
  await runGenerate(options(directory, 'r1'), undefined, quiet, quiet);
  const before = snapshot(directory);
  failure.step = 'registry';
  await expect(runGenerate(options(directory, 'r2'), undefined, quiet, quiet)).rejects.toThrow('simulated registry failure');
  expect(snapshot(directory)).toEqual(before);
});

test('E2E-20 a failed copy write keeps the fingerprint used as pending', async (t) => {
  const directory = workspace(t);
  setup(directory);
  failure.step = 'publish';
  await expect(runGenerate(options(directory, 'r1'), undefined, quiet, quiet)).rejects.toThrow('pending');
  const registry = readRegistry(directory);
  expect(registry.copies).toHaveLength(1);
  expect(registry.copies[0]?.status).toBe('pending');
  expect(
    readdirSync(directory)
      .filter((name) => name.endsWith('.md'))
      .sort()
  ).toEqual(['book.md']);
  expect(readdirSync(directory).some((name) => name.endsWith('.tmp') || name.endsWith('.lock'))).toBe(false);
  // The next run gives a new fingerprint. The pending one is never given again.
  failure.step = '';
  const output = await runGenerate(options(directory, 'r2'), undefined, quiet, quiet);
  expect(output && existsSync(output)).toBe(true);
  const copies = readRegistry(directory).copies;
  expect(copies).toHaveLength(2);
  expect(key(copies[0]!)).not.toBe(key(copies[1]!));
});

test('E2E-20 a held lock stops the generation with a recovery message', async (t) => {
  const directory = workspace(t);
  setup(directory);
  const registry = join(directory, 'retrace-registry.json');
  writeFileSync(`${registry}.lock`, JSON.stringify({ tool: 'tx-retrace', pid: 999999999, host: 'another-host', createdAt: '2026-01-01T00:00:00.000Z' }));
  await expect(acquireLock(registry, 100)).rejects.toThrow('удалите файл блокировки вручную');
  // The lock file of another process stays in place.
  expect(readFileSync(`${registry}.lock`, 'utf8')).toContain('another-host');
});

test('a failed generation shows no hash block', async (t) => {
  const directory = workspace(t);
  setup(directory);
  // The first copy makes the registry. The failures are in the next runs, which replace it.
  await runGenerate(options(directory, 'r0'), undefined, quiet, quiet);
  for (const step of ['registry', 'publish']) {
    const lines: string[] = [];
    failure.step = step;
    await expect(runGenerate(options(directory, `r-${step}`), undefined, (text) => lines.push(text), quiet)).rejects.toThrow();
    expect(lines.filter((line) => /^(Copy ID|Registry entry SHA-256|Markdown SHA-256): /.test(line))).toEqual([]);
  }
});

test('a failed final registry write is an error: the copy and the pending record stay, no hash block', async (t) => {
  const directory = workspace(t);
  setup(directory);
  await runGenerate(options(directory, 'r0'), undefined, quiet, quiet);
  const lines: string[] = [];
  const emitted: string[] = [];
  failure.step = 'issued';
  await expect(
    runGenerate(
      options(directory, 'r1'),
      undefined,
      (text) => lines.push(text),
      (line) => emitted.push(line)
    )
  ).rejects.toThrow('не завершена');
  expect(emitted).toEqual([]);
  const record = readRegistry(directory).copies[1];
  expect(record?.status).toBe('pending');
  expect(existsSync(join(directory, record!.output))).toBe(true);
  expect(lines.filter((line) => /^(Copy ID|Registry entry SHA-256|Markdown SHA-256): /.test(line))).toEqual([]);
});

test('a future registry over the size limit stops the generation before the copy is written', async (t) => {
  const directory = workspace(t);
  setup(directory);
  await runGenerate(options(directory, 'r0'), undefined, quiet, quiet);
  const before = snapshot(directory);
  // The current registry can be read. A registry with one more record is over the limit.
  failure.registryLimit = Buffer.byteLength(readFileSync(join(directory, 'retrace-registry.json'), 'utf8')) + 10;
  failure.temporaries = 0;
  const lines: string[] = [];
  const emitted: string[] = [];
  await expect(
    runGenerate(
      options(directory, 'r1'),
      undefined,
      (text) => lines.push(text),
      (line) => emitted.push(line)
    )
  ).rejects.toThrow('Файлы и реестр не изменены');
  expect(failure.temporaries).toBe(0);
  expect(snapshot(directory)).toEqual(before);
  expect(emitted).toEqual([]);
  expect(lines.filter((line) => /^(Copy ID|Registry entry SHA-256|Markdown SHA-256): /.test(line))).toEqual([]);
});

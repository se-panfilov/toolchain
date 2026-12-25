// E2E-20: write failures inside the generation. The file functions are replaced to fail at one step.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type * as Files from '@reTrace/files';
import { acquireLock } from '@reTrace/files';
import { type GenerateOptions, runGenerate } from '@reTrace/flows';
import { beforeEach, expect, test, vi } from 'vitest';

import { key, readRegistry, setup, snapshot, workspace } from './helpers.js';

const failure = vi.hoisted(() => ({ step: '' }));

vi.mock('@reTrace/files', async (original) => {
  const actual = await original<typeof Files>();
  return {
    ...actual,
    publishNew: (temporary: string, target: string, label: string) => {
      if (failure.step === 'publish') throw new actual.FileError(`simulated failure for ${label}`);
      actual.publishNew(temporary, target, label);
    },
    replaceAtomic: (target: string, data: string, expectedHash: string, label: string) => {
      if (failure.step === 'registry') throw new actual.FileError('simulated registry failure');
      actual.replaceAtomic(target, data, expectedHash, label);
    }
  };
});

beforeEach(() => {
  failure.step = '';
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

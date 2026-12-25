// Independent sets of control points in one registry: an edition with new control point identifiers
// starts with --allow-disjoint-control-points, and the records of the earlier edition stay used.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { identify } from '@reTrace/identify';
import { parseRegistry } from '@reTrace/registry';
import { expect, test } from 'vitest';

import { configText, key, type PointFixture, readRegistry, type Result, run, runAsync, snapshot, workspace } from './helpers.js';

// Edition A and edition B of one work. The identifiers have no common element.
const editionA: PointFixture[] = [
  { id: 'v1-1', original: 'The kettle whistled in the kitchen.', texts: ['The kettle sang in the kitchen.', 'The kettle hissed on the stove.'] },
  { id: 'v1-2', original: 'A grey cat slept on the windowsill.', texts: ['A ginger cat slept on the windowsill.', 'A black cat dozed by the stove.'] },
  { id: 'v1-3', original: 'Rain tapped on the glass.', texts: ['Snow fell past the glass.', 'Hail rattled on the glass.'] }
];
const editionB: PointFixture[] = [
  { id: 'v2-1', original: 'The ship left the harbor at dawn.', texts: ['The ship sailed out at first light.', 'The ship slipped away before sunrise.'] },
  { id: 'v2-2', original: 'Gulls circled above the mast.', texts: ['Gulls screamed above the mast.', 'Terns wheeled over the deck.'] },
  { id: 'v2-3', original: 'The captain studied the map.', texts: ['The captain unrolled the chart.', 'The captain traced the route on the map.'] }
];
// 3 × 3 × 3 = 27 combinations, one reserved for the original texts.
const free = 26;

function manuscript(title: string, points: readonly PointFixture[]): string {
  const parts = [`# ${title}`, ''];
  points.forEach((point, index) => {
    parts.push(`${title}, part ${index + 1}. The words before point ${point.id} stay the same in each copy.`, '');
    parts.push(`<!-- retrace:ct:${point.id}:start -->${point.original}<!-- retrace:ct:${point.id}:end --> After point ${point.id} the ${title} goes on.`, '');
  });
  parts.push('The end.', '');
  return parts.join('\n');
}

function setupEditions(directory: string): void {
  writeFileSync(join(directory, 'bookA.md'), manuscript('Harbor Town', editionA));
  writeFileSync(join(directory, 'retraceA.yml'), configText(editionA, null));
  writeFileSync(join(directory, 'bookB.md'), manuscript('Open Sea', editionB));
  writeFileSync(join(directory, 'retraceB.yml'), configText(editionB, null));
}

const registryName = 'registry.json';

function args(edition: 'A' | 'B', recipient: string, extra: readonly string[]): string[] {
  return ['generate', `book${edition}.md`, '--config', `retrace${edition}.yml`, '--registry', registryName, '--recipient', recipient, '--output', `${recipient}.md`, '--yes', ...extra];
}

function generate(directory: string, edition: 'A' | 'B', recipient: string, extra: readonly string[] = []): Result {
  return run(args(edition, recipient, extra), directory);
}

type Copy = ReturnType<typeof readRegistry>['copies'][number];
const copies = (directory: string): Copy[] => readRegistry(directory, registryName).copies;
const registryText = (directory: string): string => readFileSync(join(directory, registryName), 'utf8');
const recordOf = (directory: string, copyId: string): unknown => (JSON.parse(registryText(directory)) as { copies: { copyId: string }[] }).copies.find((copy) => copy.copyId === copyId);

function statusNumbers(directory: string, edition: 'A' | 'B'): { used: number; remaining: number; output: string } {
  const result = run(['status', `book${edition}.md`, '--config', `retrace${edition}.yml`, '--registry', registryName], directory);
  const output = result.stdout + result.stderr;
  const number = (label: string): number => Number(new RegExp(`${label}: (\\d+)`).exec(output)?.[1] ?? NaN);
  return { used: number('Использовано в текущей конфигурации'), remaining: number('Осталось'), output };
}

const isNew = (result: Result): boolean => result.stderr.includes('Новый набор КТ');

test('two editions with disjoint control points share one registry', (t) => {
  const directory = workspace(t);
  setupEditions(directory);

  // 1. The first copy of edition A makes the registry.
  const a1 = generate(directory, 'A', 'a1', ['--create-registry']);
  expect(a1.status, a1.stderr).toBe(0);
  const [recordA1] = copies(directory);
  const savedA1 = recordOf(directory, recordA1!.copyId);

  // 2. Edition B without the option stops. Nothing changes.
  const before = snapshot(directory);
  const refused = generate(directory, 'B', 'b1');
  expect(refused.status).not.toBe(0);
  expect(refused.stdout).toBe('');
  expect(refused.stderr).toContain('--allow-disjoint-control-points');
  expect(snapshot(directory)).toEqual(before);

  // 3. The dry run stops without the option and shows a warning with it. Nothing is written in both runs.
  const dryRefused = generate(directory, 'B', 'b1', ['--dry-run']);
  expect(dryRefused.status).not.toBe(0);
  const dryAllowed = generate(directory, 'B', 'b1', ['--dry-run', '--allow-disjoint-control-points']);
  expect(dryAllowed.status, dryAllowed.stderr).toBe(0);
  expect(isNew(dryAllowed)).toBe(true);
  expect(dryAllowed.stdout).toBe('');
  expect(snapshot(directory)).toEqual(before);

  // 4. Edition B with the option: a new record, the record of A1 does not change.
  const b1 = generate(directory, 'B', 'b1', ['--allow-disjoint-control-points']);
  expect(b1.status, b1.stderr).toBe(0);
  expect(isNew(b1)).toBe(true);
  expect(b1.stdout.trim()).toBe(join(directory, 'b1.md'));
  expect(copies(directory)).toHaveLength(2);
  const recordB1 = copies(directory)[1]!;
  expect(recordB1.copyId).not.toBe(recordA1!.copyId);
  expect(recordOf(directory, recordA1!.copyId)).toEqual(savedA1);
  const savedB1 = recordOf(directory, recordB1.copyId);

  // 5. Next copies of both editions need no option and give new fingerprints.
  for (const [edition, recipient] of [
    ['B', 'b2'],
    ['A', 'a2']
  ] as const) {
    const result = generate(directory, edition, recipient);
    expect(result.status, result.stderr).toBe(0);
    expect(isNew(result)).toBe(false);
  }
  // The option with common identifiers changes nothing: the used combinations stay used.
  const b3 = generate(directory, 'B', 'b3', ['--allow-disjoint-control-points']);
  expect(b3.status, b3.stderr).toBe(0);
  expect(isNew(b3)).toBe(false);
  // 10. Another book version and another configuration path with the same identifiers.
  copyFileSync(join(directory, 'retraceA.yml'), join(directory, 'retraceA-copy.yml'));
  const a3 = run(['generate', 'bookA.md', '--config', 'retraceA-copy.yml', '--registry', registryName, '--recipient', 'a3', '--book-version', '9.9.9', '--output', 'a3.md', '--yes'], directory);
  expect(a3.status, a3.stderr).toBe(0);

  const all = copies(directory);
  expect(all).toHaveLength(6);
  expect(new Set(all.map((copy) => copy.copyId)).size).toBe(6);
  expect(new Set(all.map(key)).size).toBe(6);
  expect(recordOf(directory, recordA1!.copyId)).toEqual(savedA1);
  expect(recordOf(directory, recordB1.copyId)).toEqual(savedB1);
  // The registry reader checks each record hash.
  expect(() => parseRegistry(registryText(directory))).not.toThrow();

  // 6. The capacity of each set counts only its own copies.
  const statusA = statusNumbers(directory, 'A');
  expect(statusA.used).toBe(3);
  expect(statusA.remaining).toBe(free - 3);
  const statusB = statusNumbers(directory, 'B');
  expect(statusB.used).toBe(3);
  expect(statusB.remaining).toBe(free - 3);
  expect(statusB.output).not.toContain('нет общих ID КТ');

  // 7. Each copy is identified by SHA-256, and as text after a change of bytes, without a configuration.
  const records = parseRegistry(registryText(directory)).copies;
  for (const record of records) {
    const exact = run(['identify', record.output, '--registry', registryName], directory);
    expect(exact.stdout).toContain('побайтово');
    expect(exact.stdout).toContain(record.copyId);
    const changed = readFileSync(join(directory, record.output), 'utf8').replaceAll(' ', '  ');
    const analysis = identify(changed, records);
    expect(analysis.verdict).toBe('unique');
    expect(analysis.candidates[0]?.record.copyId).toBe(record.copyId);
  }

  // 8. A text with a copy of each edition is not a unique match.
  const mixed = `${readFileSync(join(directory, 'a1.md'), 'utf8')}\n\n${readFileSync(join(directory, 'b1.md'), 'utf8')}`;
  expect(identify(mixed, records).verdict).not.toBe('unique');
});

test('status shows a new set of control points without the option and does not count the other set', (t) => {
  const directory = workspace(t);
  setupEditions(directory);
  expect(generate(directory, 'A', 'a1', ['--create-registry']).status).toBe(0);
  const status = statusNumbers(directory, 'B');
  expect(status.output).toContain('нет общих ID КТ');
  expect(status.output).not.toContain('удален');
  expect(status.used).toBe(0);
  expect(status.remaining).toBe(free);
});

test('parallel generation of both editions keeps each record', async (t) => {
  const directory = workspace(t);
  setupEditions(directory);
  expect(generate(directory, 'A', 'a0', ['--create-registry']).status).toBe(0);
  expect(generate(directory, 'B', 'b0', ['--allow-disjoint-control-points']).status).toBe(0);
  const earlier = copies(directory).map((copy) => [copy.copyId, recordOf(directory, copy.copyId)] as const);
  const runs = ['A', 'B', 'A', 'B', 'A', 'B'].map((edition, index) => runAsync(args(edition as 'A' | 'B', `p${index}`, []), directory));
  const results = await Promise.all(runs);
  const succeeded = results.filter((result) => result.status === 0).length;
  // A run can stop on the lock timeout. Then it changed nothing.
  for (const result of results) if (result.status !== 0) expect(result.stderr).toContain('Реестр занят');
  const all = copies(directory);
  expect(all).toHaveLength(2 + succeeded);
  expect(new Set(all.map((copy) => copy.copyId)).size).toBe(all.length);
  expect(new Set(all.map(key)).size).toBe(all.length);
  for (const [copyId, record] of earlier) expect(recordOf(directory, copyId)).toEqual(record);
  expect(() => parseRegistry(registryText(directory))).not.toThrow();
}, 120_000);

// Competing evidence of an ambiguous point: a copy of another set of control points whose variations are
// in the text, but at more than one possible place, is shown and makes the result not unique.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { identify } from '@reTrace/identify';
import { type CopyRecord, parseRegistry } from '@reTrace/registry';
import { expect, test } from 'vitest';

import { configText, type PointFixture, run, workspace } from './helpers.js';

const points = (prefix: 'A' | 'B'): PointFixture[] =>
  [1, 2, 3, 4].map((index) => ({ id: `${prefix}${index}`, original: `Original phrase ${prefix}${index}.`, texts: [`Special variant ${prefix}${index}.`], withOriginal: false }));

const words: Record<string, string> = {
  A1: 'lanterns harbor',
  A2: 'orchard ladder',
  A3: 'violin attic',
  A4: 'compass glacier',
  B1: 'meadow falcon',
  B2: 'bakery chimney',
  B3: 'quarry engine',
  B4: 'island beacon'
};

/** One paragraph with a control point and its own context. */
const paragraph = (id: string, text: string): string =>
  `The context before sentence ${id} has different meaningful words about ${words[id]}.\n${text}\nThe context after sentence ${id} has different meaningful words about ${words[id]}.`;

function manuscript(prefix: 'A' | 'B'): string {
  const parts = points(prefix).map((point) => paragraph(point.id, `<!-- retrace:ct:${point.id}:start -->${point.original}<!-- retrace:ct:${point.id}:end -->`));
  return `# Edition ${prefix}\n\n${parts.join('\n\n')}\n`;
}

/** Generate copy A of edition 1.0.0 and copy B of edition 2.0.0 with a new set of control points. */
function generateBoth(directory: string): { a: CopyRecord; b: CopyRecord } {
  for (const prefix of ['A', 'B'] as const) {
    writeFileSync(join(directory, `book${prefix}.md`), manuscript(prefix));
    writeFileSync(join(directory, `retrace${prefix}.yml`), configText(points(prefix), null));
  }
  const common = ['--registry', 'registry.json', '--yes'];
  const a = run(['generate', 'bookA.md', '--config', 'retraceA.yml', '--recipient', 'reader-a', '--book-version', '1.0.0', '--output', 'a.md', '--create-registry', ...common], directory);
  expect(a.status, a.stderr).toBe(0);
  const b = run(
    ['generate', 'bookB.md', '--config', 'retraceB.yml', '--recipient', 'reader-b', '--book-version', '2.0.0', '--output', 'b.md', '--allow-disjoint-control-points', ...common],
    directory
  );
  expect(b.status, b.stderr).toBe(0);
  const [recordA, recordB] = parseRegistry(readFileSync(join(directory, 'registry.json'), 'utf8')).copies;
  return { a: recordA!, b: recordB! };
}

const fragment = (record: CopyRecord, id: string): string => paragraph(id, record.fingerprint.find((entry) => entry.id === id)?.text ?? '');

function identifyFile(directory: string, name: string, text: string): string {
  writeFileSync(join(directory, name), text);
  return run(['identify', name, '--registry', 'registry.json'], directory).stdout;
}

test('a text with copy A and duplicated fragments of copy B is not a unique match of A', (t) => {
  const directory = workspace(t);
  const { a, b } = generateBoth(directory);
  const fragmentsA = ['A1', 'A2', 'A3', 'A4'].map((id) => fragment(a, id));
  const fragmentsB = ['B1', 'B2', 'B3', 'B4'].flatMap((id) => [fragment(b, id), fragment(b, id)]);
  const text = [...fragmentsA, ...fragmentsB].join('\n\n');
  const analysis = identify(text, [a, b]);
  expect(analysis.verdict).not.toBe('unique');
  expect(analysis.verdict).toBe('contradictory');
  const resultA = analysis.candidates.find((result) => result.record === a);
  const resultB = analysis.candidates.find((result) => result.record === b);
  expect(resultA?.matched).toBe(4);
  // The ambiguous places do not confirm B.
  expect(resultB?.matched).toBe(0);
  expect(resultB?.ambiguous).toBe(4);

  const output = identifyFile(directory, 'mixed.txt', text);
  expect(output).not.toContain('Найдено уникальное соответствие.');
  expect(output).toContain('Найдены противоречивые совпадения');
  expect(output).toContain(a.copyId);
  expect(output).toContain(b.copyId);
  expect(output).toContain('текст найден в нескольких подходящих местах');
  expect(output).toContain('в нескольких подходящих местах. Такие КТ не засчитаны');
});

test('a text with copy A and copy B without duplicates is not unique', (t) => {
  const directory = workspace(t);
  const { a, b } = generateBoth(directory);
  const text = [...['A1', 'A2', 'A3', 'A4'].map((id) => fragment(a, id)), ...['B1', 'B2', 'B3', 'B4'].map((id) => fragment(b, id))].join('\n\n');
  expect(identify(text, [a, b]).verdict).toBe('multiple');
  expect(identifyFile(directory, 'mixed.txt', text)).not.toContain('Найдено уникальное соответствие.');
});

test('each issued copy is identified by SHA-256 and as changed text', (t) => {
  const directory = workspace(t);
  const { a, b } = generateBoth(directory);
  for (const record of [a, b]) {
    const exact = run(['identify', record.output, '--registry', 'registry.json'], directory).stdout;
    expect(exact).toContain('побайтово');
    expect(exact).toContain(record.copyId);
    const changed = readFileSync(join(directory, record.output), 'utf8').replaceAll(' ', '  ');
    const output = identifyFile(directory, `changed-${record.output}`, changed);
    expect(output).toContain('Найдено уникальное соответствие.');
    expect(output).toContain(record.copyId);
  }
});

test('an ambiguous original text of another set does not stop a unique match', (t) => {
  const directory = workspace(t);
  const { a, b } = generateBoth(directory);
  // A record of set B whose texts are the original texts: the original text is common to many copies.
  const originalB: CopyRecord = { ...b, copyId: 'ffffffff', fingerprint: b.fingerprint.map((entry) => ({ ...entry, text: entry.original })) };
  const text = [...['A1', 'A2', 'A3', 'A4'].map((id) => fragment(a, id)), ...['B1', 'B2', 'B3', 'B4'].flatMap((id) => [fragment(originalB, id), fragment(originalB, id)])].join('\n\n');
  const analysis = identify(text, [a, b, originalB]);
  expect(analysis.candidates.find((result) => result.record === originalB)?.ambiguous).toBe(4);
  expect(analysis.verdict).toBe('unique');
  expect(analysis.candidates[0]?.record).toBe(a);
});

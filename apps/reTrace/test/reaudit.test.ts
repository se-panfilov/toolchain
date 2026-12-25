// Regressions for the findings of the 1.0.0 audit: the known texts of a control point after an edit of
// its original text, ambiguous places of a control point, and the temporary copy after a failed check.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { identify } from '@reTrace/identify';
import { type CopyRecord, type FingerprintEntry, parseRegistry, withRecordHash } from '@reTrace/registry';
import { describe, expect, test } from 'vitest';

import { configText, type PointFixture, readRegistry, run, setup, snapshot, workspace } from './helpers.js';

/** A control point with its own context sentences. The context of each point is different. */
type Place = { id: string; original: string; text: string; before: string; after: string };

const first: Place = {
  id: '1',
  original: 'Она посмотрела на него.',
  text: 'Она улыбнулась.',
  before: 'Вечером в старой библиотеке было тихо и темно.',
  after: 'За окном шумел осенний ветер и скрипели ставни.'
};
const rain: Place = { id: '2', original: 'Пошёл мелкий дождь.', text: 'Хлынул ливень.', before: 'Утром караван вышел из северных ворот города.', after: 'Погонщики накрыли тюки тяжёлым брезентом.' };
const candles: Place = { id: '3', original: 'Зал осветили лампы.', text: 'Свечи озарили зал.', before: 'Гости собрались в бальном зале к полуночи.', after: 'Музыканты настроили скрипки и флейты.' };
const streets: Place = { id: '4', original: 'Улицы опустели.', text: 'Переулки затихли.', before: 'После праздника жители разошлись по домам.', after: 'Только сторож бродил с фонарём у моста.' };
const book: Place = { id: '5', original: 'Он закрыл книгу.', text: 'Он отложил книгу.', before: 'Старик долго читал при свете камина.', after: 'Потом он поднялся и подбросил дров в огонь.' };

// Version 1.1.0 edits the original text of point 1 and gives it a longer variation that contains the old one.
const edited: Place = { ...first, original: 'Она взглянула на него.', text: 'Она улыбнулась. Потом вздохнула.' };

function manuscript(places: readonly Place[]): string {
  const paragraphs = places.map((place) => `${place.before} <!-- retrace:ct:${place.id}:start -->${place.original}<!-- retrace:ct:${place.id}:end --> ${place.after}`);
  return ['# Глава первая', '', ...paragraphs.flatMap((paragraph) => [paragraph, '']), 'Конец.', ''].join('\n');
}

/** One alternative text for each point and no original option: the generation is deterministic. */
function config(places: readonly Place[]): string {
  const points: PointFixture[] = places.map((place) => ({ id: place.id, original: place.original, texts: [place.text], withOriginal: false }));
  return configText(points, null);
}

/** Generate one copy of a version with real generate runs. Return the path of the copy. */
function generateVersion(directory: string, places: readonly Place[], version: string, recipient: string, output: string): string {
  writeFileSync(join(directory, 'book.md'), manuscript(places));
  writeFileSync(join(directory, 'retrace.yml'), config(places));
  const result = run(['generate', 'book.md', '--recipient', recipient, '--book-version', version, '--output', output, '--yes', '--create-registry'], directory);
  expect(result.status, result.stderr).toBe(0);
  return join(directory, output);
}

function registryCopies(directory: string): CopyRecord[] {
  return parseRegistry(readFileSync(join(directory, 'retrace-registry.json'), 'utf8')).copies;
}

/** Remove the paragraph with the given text from a copy. */
function withoutParagraph(text: string, phrase: string): string {
  const paragraphs = text.split('\n\n');
  const kept = paragraphs.filter((paragraph) => !paragraph.includes(phrase));
  expect(kept.length).toBe(paragraphs.length - 1);
  return kept.join('\n\n');
}

describe('P1 the known texts of a control point after an edit of its original text', () => {
  test('a copy of version 1.1.0 without its new point 5 is not identified as the copy of version 1.0.0', (t) => {
    const directory = workspace(t);
    const pathA = generateVersion(directory, [first, rain, candles, streets], '1.0.0', 'Читатель А', 'a.md');
    const pathB = generateVersion(directory, [edited, rain, candles, streets, book], '1.1.0', 'Читатель Б', 'b.md');
    const [a, b] = registryCopies(directory);
    expect(a?.fingerprint.map((entry) => entry.text)).toEqual([first.text, rain.text, candles.text, streets.text]);
    expect(b?.fingerprint.map((entry) => entry.text)).toEqual([edited.text, rain.text, candles.text, streets.text, book.text]);

    const suspect = withoutParagraph(readFileSync(pathB, 'utf8'), book.text);
    const suspectPath = join(directory, 'suspect.md');
    writeFileSync(suspectPath, suspect);
    const analysis = identify(suspect, [a!, b!]);
    expect(analysis.verdict).not.toBe('unique');
    expect(['partial', 'contradictory']).toContain(analysis.verdict);
    const resultA = analysis.candidates.find((result) => result.record === a);
    const resultB = analysis.candidates.find((result) => result.record === b);
    // The longer text at point 1 is evidence of B, not a full match of the short text of A.
    expect(resultA?.points[0]?.state).toBe('conflict');
    expect(resultA?.matched).toBeLessThan(4);
    expect(resultB?.matched).toBe(4);
    expect(resultB?.total).toBe(5);
    expect(analysis.candidates[0]?.record).toBe(b);

    const cli = run(['identify', 'suspect.md'], directory);
    expect(cli.stdout).not.toContain('Найдено уникальное соответствие.');
    expect(cli.stdout).not.toContain('побайтово');

    // The full copies are identified by SHA-256, and as text after a change of bytes and typography.
    for (const [path, record] of [
      [pathA, a],
      [pathB, b]
    ] as const) {
      const exact = run(['identify', path], directory);
      expect(exact.stdout).toContain('побайтово');
      expect(exact.stdout).toContain(record!.copyId);
      const changed = readFileSync(path, 'utf8').replaceAll('. ', '.\r\n').replaceAll(' ', '  ');
      expect(identify(changed, [a!, b!]).verdict).toBe('unique');
      expect(identify(changed, [a!, b!]).candidates[0]?.record).toBe(record);
    }
  });

  test('one old point and two new points: an edited original, nested texts, and a missing second new point', (t) => {
    const directory = workspace(t);
    generateVersion(directory, [first], '1.0.0', 'Читатель А', 'a.md');
    const pathB = generateVersion(directory, [edited, rain, candles], '2.0.0', 'Читатель Б', 'b.md');
    const [a, b] = registryCopies(directory);
    const suspect = withoutParagraph(readFileSync(pathB, 'utf8'), candles.text);
    const analysis = identify(suspect, [a!, b!]);
    expect(analysis.verdict).toBe('partial');
    expect(analysis.candidates[0]?.record).toBe(b);
    expect(analysis.candidates.find((result) => result.record === a)?.matched ?? 0).toBe(0);
    // The full copy of B without changes of the text, and the copy of A, stay unique.
    expect(identify(readFileSync(pathB, 'utf8').replaceAll(' ', '  '), [a!, b!]).candidates[0]?.record).toBe(b);
    expect(identify(readFileSync(join(directory, 'a.md'), 'utf8').replaceAll(' ', '  '), [a!, b!]).verdict).toBe('unique');
  });
});

let next = 0;
function record(entries: readonly Partial<FingerprintEntry>[]): CopyRecord {
  next++;
  return withRecordHash({
    copyId: next.toString(16).padStart(8, '0'),
    recipient: `reader-${next}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    bookVersion: null,
    sourceHash: 'a'.repeat(64),
    configHash: 'b'.repeat(64),
    outputHash: 'c'.repeat(64),
    output: `copy-${next}.md`,
    status: 'issued',
    fingerprint: entries.map((entry, index) => ({ id: String(index + 1), text: '', original: '', before: '', after: '', ...entry }))
  });
}

const sentence = (place: Pick<Place, 'before' | 'after'>, text: string): string => `${place.before} ${text} ${place.after}`;

describe('P1 ambiguous places of a control point', () => {
  test('two places of one point in its context do not give a unique result', () => {
    const copy = record([{ ...first, before: `${first.before} `, after: ` ${first.after}` }]);
    const once = sentence(first, first.text);
    expect(identify(once, [copy]).verdict).toBe('unique');
    const twice = identify(`${once}\n\nДругая глава.\n\n${once}`, [copy]);
    expect(twice.verdict).not.toBe('unique');
    expect(twice.candidates[0]?.points[0]?.state).toBe('ambiguous');
  });

  test('the order of the matched points separates two places of a repeated phrase', () => {
    const copy = record([
      { ...first, before: `${first.before} `, after: ` ${first.after}` },
      { ...rain, id: '2', before: `${rain.before} `, after: ` ${rain.after}` },
      { ...first, id: '3', before: `${first.before} `, after: ` ${first.after}` }
    ]);
    const text = [sentence(first, first.text), sentence(rain, rain.text), sentence(first, first.text)].join('\n\n');
    expect(identify(text, [copy]).verdict).toBe('unique');
  });

  test('points with the same phrase and different contexts still count', () => {
    const copy = record([
      { id: '1', text: rain.text, original: rain.original, before: `${rain.before} `, after: ` ${rain.after}` },
      { id: '2', text: rain.text, original: rain.original, before: `${streets.before} `, after: ` ${streets.after}` }
    ]);
    const text = [sentence(rain, rain.text), sentence(streets, rain.text)].join('\n\n');
    expect(identify(text, [copy]).verdict).toBe('unique');
  });
});

describe('P2 a failed registry check leaves no copy', () => {
  test.skipIf(process.platform === 'win32')('a tab in the output name: no copy, no temporary file, no registry change, no lock', (t) => {
    const directory = workspace(t);
    setup(directory);
    // Without a registry: the rejected run creates no registry.
    const before = snapshot(directory);
    const rejected = run(['generate', 'book.md', '--recipient', 'r1', '--output', 'bad\tname.md', '--yes', '--create-registry'], directory);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toContain('Файлы и реестр не изменены');
    expect(rejected.stdout).toBe('');
    expect(snapshot(directory)).toEqual(before);
    // With a valid registry: its bytes and records do not change.
    const made = run(['generate', 'book.md', '--recipient', 'r0', '--output', 'good.md', '--yes', '--create-registry'], directory);
    expect(made.status, made.stderr).toBe(0);
    const registered = snapshot(directory);
    const again = run(['generate', 'book.md', '--recipient', 'r1', '--output', 'bad\tname.md', '--yes'], directory);
    expect(again.status).not.toBe(0);
    expect(again.stdout).toBe('');
    expect(again.stderr).not.toContain('SHA-256');
    expect(snapshot(directory)).toEqual(registered);
    expect(readRegistry(directory).copies).toHaveLength(1);
  });
});

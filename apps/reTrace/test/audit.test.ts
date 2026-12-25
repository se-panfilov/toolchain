// Regressions for the findings of the 0.2.0 audit: identification, registry text policy, capacity advice,
// final registry write, unrelated registries, exact file match, and the original fingerprint.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Allocator, type Option, type Space } from '@reTrace/allocate';
import { identify } from '@reTrace/identify';
import { normalizeText } from '@reTrace/normalize';
import { type CopyRecord, type FingerprintEntry, parseRegistry, withRecordHash } from '@reTrace/registry';
import { describe, expect, test } from 'vitest';

import { cli, configText, fourPoints, generate, type PointFixture, readRegistry, run, setup, snapshot, workspace } from './helpers.js';

let next = 0;
function record(entries: readonly Partial<FingerprintEntry>[], change: Partial<CopyRecord> = {}): CopyRecord {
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
    fingerprint: entries.map((entry, index) => ({ id: String(index + 1), text: '', original: '', before: '', after: '', ...entry })),
    ...change
  });
}

const prose = (index: number): { before: string; after: string } => ({
  before: `Chapter ${index} opens in the old house by the river. Rain falls on the roof all night. `,
  after: ` The clock in hall number ${index} strikes and the family sits down for supper again.`
});

function textOf(parts: readonly { before: string; text: string; after: string }[]): string {
  return parts.map((part) => `${part.before}${part.text}${part.after}`).join('\n\n');
}

describe('P1-01 word boundaries and one occurrence for one control point', () => {
  const context = { before: 'Во дворе старого дома жил ', after: ' и он спал весь день у тёплой печки.' };

  test('a variation inside a longer word is not a match', () => {
    const copy = record([{ ...context, text: 'кот', original: 'пёс' }]);
    expect(identify(`${context.before}котёнок${context.after}`, [copy]).verdict).not.toBe('unique');
    expect(identify(`${context.before}кот${context.after}`, [copy]).verdict).toBe('unique');
  });

  test('one occurrence does not confirm four control points with the same text and context', () => {
    const same = { before: 'Он посмотрел на неё долго и молча. ', after: ' Потом наступила тихая ночь.', text: 'Она улыбнулась.', original: 'Она кивнула.' };
    const copy = record([same, same, same, same]);
    const once = `${same.before}${same.text}${same.after}`;
    const analysis = identify(once, [copy]);
    expect(analysis.verdict).not.toBe('unique');
    expect(analysis.candidates[0]?.matched ?? 0).toBeLessThan(4);
    // Four separate occurrences in the right places still count.
    expect(identify([once, once, once, once].join('\n\n'), [copy]).verdict).toBe('unique');
  });

  test('the plain and the dehyphenated forms of one occurrence count once', () => {
    const same = { before: 'The night was cold and the wind was strong. ', after: ' Nobody answered the door.', text: 'She knocked twice.', original: 'She waited.' };
    const copy = record([same, same]);
    const broken = `${same.before}She knock-\ned twice.${same.after}`;
    expect(identify(broken, [copy]).verdict).not.toBe('unique');
  });

  test('the order of control points in the record is used', () => {
    const one = { ...prose(1), text: 'The red door opened.', original: 'The door opened.' };
    const two = { ...prose(1), text: 'The blue door opened.', original: 'The door opened slowly.' };
    const copy = record([one, two]);
    // The occurrences exist, but in the wrong order for the record.
    expect(identify(textOf([two, one]), [copy]).verdict).not.toBe('unique');
    expect(identify(textOf([one, two]), [copy]).verdict).toBe('unique');
  });

  test('a variation that is a part of another variation is matched only as a whole phrase', () => {
    const short = record([{ ...prose(1), text: 'He left.', original: 'He stayed.' }]);
    const long = record([{ ...prose(1), text: 'He left. Quietly.', original: 'He stayed.' }]);
    const longText = identify(textOf([{ ...prose(1), text: 'He left. Quietly.' }]), [short, long]);
    expect(longText.verdict).toBe('unique');
    expect(longText.candidates[0]?.record).toBe(long);
    expect(longText.candidates.find((result) => result.record === short)?.matched ?? 0).toBe(0);
    const shortText = identify(textOf([{ ...prose(1), text: 'He left.' }]), [short, long]);
    expect(shortText.verdict).toBe('unique');
    expect(shortText.candidates[0]?.record).toBe(short);
  });

  test('typography, line breaks, and a running head do not break a match', () => {
    const entry = { ...prose(2), text: '"It is late," she said - and smiled.', original: 'She said nothing.' };
    const copy = record([entry]);
    const pdf = `Chapter 2 opens in the old house by the river. Rain falls on the roof all night.\n\n12   THE BOOK\n\n«It is late,» she said — and smi-\nled. The clock in hall number 2 strikes and the family sits down for supper again.`;
    expect(identify(pdf, [copy]).verdict).toBe('unique');
  });
});

function expectUnique(analysis: ReturnType<typeof identify>, expected: CopyRecord): void {
  expect(analysis.verdict).toBe('unique');
  expect(analysis.candidates[0]?.record).toBe(expected);
}

describe('P1-02 competing evidence from records with other control points', () => {
  const originals = ['The cat slept.', 'The dog barked.', 'The bird sang.', 'The fish swam.'];
  const point = (index: number, text: string): Partial<FingerprintEntry> & { before: string; after: string; text: string } => ({
    ...prose(index + 1),
    id: String(index + 1),
    text,
    original: originals[index] ?? ''
  });
  // A: an old version with one control point. B: a new version with four. Their texts at point 1 differ.
  const a = record([point(0, 'The cat purred.')], { bookVersion: '1.0.0' });
  const b = record([point(0, 'The cat yawned.'), point(1, 'The dog howled.'), point(2, 'The bird whistled.'), point(3, 'The fish jumped.')], { bookVersion: '2.0.0' });
  // C: a new version copy that keeps the original text at point 2.
  const c = record([point(0, 'The cat stretched.'), point(1, 'The dog barked.'), point(2, 'The bird chirped.'), point(3, 'The fish dived.')], { bookVersion: '2.0.0' });
  const all = [a, b, c];

  test('a text with point 1 of A and points 2 to 4 of B is contradictory and shows both', () => {
    const mixed = textOf([point(0, 'The cat purred.'), point(1, 'The dog howled.'), point(2, 'The bird whistled.'), point(3, 'The fish jumped.')]);
    const analysis = identify(mixed, all);
    expect(analysis.verdict).toBe('contradictory');
    const shown = analysis.candidates.map((result) => result.record.copyId);
    expect(shown).toContain(a.copyId);
    expect(shown).toContain(b.copyId);
  });

  test('an unchanged copy of each version is still unique', () => {
    // The old version text has the original wording where the new version later added points 2 to 4.
    const oldCopy = textOf([point(0, 'The cat purred.'), point(1, originals[1]!), point(2, originals[2]!), point(3, originals[3]!)]);
    expectUnique(identify(oldCopy, all), a);
    const newCopy = textOf([point(0, 'The cat yawned.'), point(1, 'The dog howled.'), point(2, 'The bird whistled.'), point(3, 'The fish jumped.')]);
    expectUnique(identify(newCopy, all), b);
    const third = textOf([point(0, 'The cat stretched.'), point(1, 'The dog barked.'), point(2, 'The bird chirped.'), point(3, 'The fish dived.')]);
    expectUnique(identify(third, all), c);
  });

  test('a removed control point in a later version does not hide the earlier copies', () => {
    const later = record([point(0, 'The cat hissed.'), point(1, 'The dog growled.')], { bookVersion: '3.0.0' });
    const newCopy = textOf([point(0, 'The cat yawned.'), point(1, 'The dog howled.'), point(2, 'The bird whistled.'), point(3, 'The fish jumped.')]);
    expectUnique(identify(newCopy, [...all, later]), b);
    const laterCopy = textOf([point(0, 'The cat hissed.'), point(1, 'The dog growled.'), point(2, originals[2]!), point(3, originals[3]!)]);
    expectUnique(identify(laterCopy, [...all, later]), later);
  });

  test('a pending record is reported as pending', () => {
    const pending = record([point(0, 'The cat sneezed.')], { status: 'pending' });
    const analysis = identify(textOf([point(0, 'The cat sneezed.')]), [pending]);
    expect(analysis.verdict).toBe('unique');
    expect(analysis.candidates[0]?.record.status).toBe('pending');
  });
});

describe('P1-03 the registry accepts each text that generation can write', () => {
  test('a soft hyphen in the context before a control point', (t) => {
    const directory = workspace(t);
    const points: PointFixture[] = [{ id: '1', original: 'She looked at him.', texts: ['She glanced at him.'] }];
    writeFileSync(join(directory, 'book.md'), 'The long cor\u00ADridor was dark. <!-- retrace:ct:1:start -->She looked at him.<!-- retrace:ct:1:end --> Then she left.\n');
    writeFileSync(join(directory, 'retrace.yml'), configText(points, null));
    const result = generate(directory, 'r1');
    expect(result.status, result.stderr).toBe(0);
    expect(run(['status', 'book.md'], directory).status).toBe(0);
    const identified = run(['identify', result.stdout.trim()], directory);
    expect(identified.status, identified.stderr).toBe(0);
    expect(identified.stdout).toContain(readRegistry(directory).copies[0]!.copyId);
  });

  test('a CRLF that the 120-character context boundary divides', (t) => {
    const directory = workspace(t);
    const points: PointFixture[] = [{ id: '1', original: 'She looked at him.', texts: ['She glanced at him.'] }];
    // 119 characters after the control point, then CRLF: the stored context ends with a lone CR.
    const tail = ` ${'x'.repeat(117)}.`;
    expect(tail).toHaveLength(119);
    writeFileSync(join(directory, 'book.md'), `Intro line.\r\n\r\nShe came in. <!-- retrace:ct:1:start -->She looked at him.<!-- retrace:ct:1:end -->${tail}\r\nNext line here.\r\n`);
    writeFileSync(join(directory, 'retrace.yml'), configText(points, null));
    const result = generate(directory, 'r1');
    expect(result.status, result.stderr).toBe(0);
    const stored = JSON.parse(readFileSync(join(directory, 'retrace-registry.json'), 'utf8')) as { copies: CopyRecord[] };
    expect(stored.copies[0]?.fingerprint[0]?.after.endsWith('\r')).toBe(true);
    expect(run(['status', 'book.md'], directory).status).toBe(0);
    expect(run(['identify', result.stdout.trim()], directory).stdout).toContain(readRegistry(directory).copies[0]!.copyId);
  });

  test('content fields accept control and format characters, service fields do not', () => {
    const copy = record([{ ...prose(1), before: 'a\u00ADb\r', after: '\u0007x', text: 'T\u200Bext.', original: 'O.' }]);
    const text = JSON.stringify({ format: 'tx-retrace-registry', schemaVersion: 1, copies: [copy] });
    expect(parseRegistry(text).copies[0]?.recordHash).toBe(copy.recordHash);
    const bad = JSON.stringify({ format: 'tx-retrace-registry', schemaVersion: 1, copies: [{ ...copy, recipient: 'a\u0007b' }] });
    expect(() => parseRegistry(bad)).toThrow('recipient');
  });
});

describe('P2-01 capacity after exhaustion', () => {
  const opt = (text: string, original = false): Option => ({ original, text, normalized: normalizeText(text) });
  const point = (id: string, count: number): Option[] => [opt(`${id} original`, true), ...Array.from({ length: count - 1 }, (_, index) => opt(`${id} variation ${index + 1}`))];
  const space = (ids: string[], counts: number[]): Space => ({ ids, options: ids.map((id, index) => point(id, counts[index] ?? 0)) });

  test('255 copies with 4 × 4 × 4 × 4: a new variation adds 64 combinations, a new point adds 3', () => {
    const base = space(['1', '2', '3', '4'], [4, 4, 4, 4]);
    const fingerprints = [];
    for (let i = 1; i < 256; i++) {
      const digits = [0, 1, 2, 3].map((level) => Math.floor(i / 4 ** level) % 4);
      fingerprints.push(new Map(base.ids.map((id, level) => [id, base.options[level]![digits[level]!]!.normalized])));
    }
    expect(new Allocator(base, fingerprints).capacity()).toMatchObject({ total: 256n, remaining: 0n });
    expect(new Allocator(space(['1', '2', '3', '4', '5'], [4, 4, 4, 4, 4]), fingerprints).capacity()).toMatchObject({ total: 1024n, remaining: 3n });
    expect(new Allocator(space(['1', '2', '3', '4'], [5, 4, 4, 4]), fingerprints).capacity()).toMatchObject({ total: 320n, remaining: 64n });
  });

  test('the exhaustion message recommends new variations first', (t) => {
    const directory = workspace(t);
    setup(directory, [{ id: 'a', original: 'The kettle whistled.', texts: ['The kettle sang.'] }]);
    expect(generate(directory, 'r1').status).toBe(0);
    const result = generate(directory, 'r2');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('новые вариации');
    expect(result.stderr).toContain('не гарантирует');
    const status = run(['status', 'book.md'], directory);
    expect(status.stdout).toContain('новые вариации');
  });
});

describe('P2-02 a failed final registry write is not a success', () => {
  const preload = fileURLToPath(new URL('./fixtures/fail-registry-rename.cjs', import.meta.url));

  test('exit code 1, no path on stdout, no hash block, the copy and the pending record stay', (t) => {
    const directory = workspace(t);
    setup(directory);
    const result = spawnSync(process.execPath, ['--require', preload, cli, 'generate', 'book.md', '--recipient', 'r1', '--yes', '--create-registry'], {
      cwd: directory,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      timeout: 120000
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toMatch(/^Copy ID: /m);
    const copies = readRegistry(directory).copies;
    expect(copies).toHaveLength(1);
    expect(copies[0]?.status).toBe('pending');
    expect(result.stderr).toContain(copies[0]!.output);
    expect(result.stderr).toContain('pending');
    expect(readFileSync(join(directory, copies[0]!.output), 'utf8')).toContain('This copy is for r1 only.');
  });
});

describe('P2-03 a registry without common control points', () => {
  test('generation and the dry run stop when all identifiers changed', (t) => {
    const directory = workspace(t);
    setup(directory);
    expect(generate(directory, 'r1').status).toBe(0);
    const renamed = fourPoints.map((point) => ({ ...point, id: `new-${point.id}` }));
    setup(directory, renamed);
    const before = snapshot(directory);
    for (const extra of [[], ['--dry-run']]) {
      const result = generate(directory, 'r2', extra);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('нет общих КТ');
    }
    expect(snapshot(directory)).toEqual(before);
  });

  test('a changed original text with the same identifier gives a warning, a small edit does not', (t) => {
    const directory = workspace(t);
    setup(directory);
    expect(generate(directory, 'r1').status).toBe(0);
    const edited = fourPoints.map((point, index) =>
      index === 0 ? { ...point, original: 'She looked at him very gloomily.' } : index === 1 ? { ...point, original: 'A ship sailed far away on the sea.' } : point
    );
    setup(directory, edited);
    const result = generate(directory, 'r2');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('КТ2: исходный текст сильно отличается');
    expect(result.stderr).not.toContain('КТ1: исходный текст сильно отличается');
  });
});

describe('E-01 exact SHA-256 match', () => {
  test('an exact copy, a changed copy, an unknown file, and a pending record', (t) => {
    const directory = workspace(t);
    setup(directory);
    const first = generate(directory, 'r1');
    expect(first.status).toBe(0);
    const path = first.stdout.trim();
    const copy = readRegistry(directory).copies[0]!;
    const exact = run(['identify', path], directory);
    expect(exact.stdout).toContain('побайтово');
    expect(exact.stdout).toContain(copy.copyId);
    // A typographic change: no exact match, the text analysis still finds the copy.
    writeFileSync(join(directory, 'changed.txt'), `${readFileSync(path, 'utf8')}\nExtra line.\n`);
    const changed = run(['identify', 'changed.txt'], directory);
    expect(changed.stdout).not.toContain('побайтово');
    expect(changed.stdout).toContain(copy.copyId);
    writeFileSync(join(directory, 'other.txt'), 'Nothing to see here.\n');
    expect(run(['identify', 'other.txt'], directory).stdout).not.toContain('побайтово');
    // Pending state and two records with the same hash.
    const registryPath = join(directory, 'retrace-registry.json');
    const stored = JSON.parse(readFileSync(registryPath, 'utf8')) as { copies: Record<string, unknown>[] };
    const pendingCopy: Record<string, unknown> = { ...stored.copies[0], status: 'pending' };
    writeFileSync(registryPath, JSON.stringify({ ...stored, copies: [pendingCopy] }));
    const pending = run(['identify', path], directory);
    expect(pending.stdout).toContain('pending');
    // A record of the earlier schema, without a record hash, with the same file hash.
    const twin = Object.fromEntries(Object.entries({ ...pendingCopy, copyId: 'ffffffff' }).filter(([key]) => key !== 'recordHash' && key !== 'recordHashVersion'));
    writeFileSync(registryPath, JSON.stringify({ ...stored, copies: [pendingCopy, twin] }));
    const twins = run(['identify', path], directory);
    expect(twins.stdout).toContain(copy.copyId);
    expect(twins.stdout).toContain('ffffffff');
  });
});

describe('E-02 the original text equals an earlier variation', () => {
  test('status warns and names the copy and its version', (t) => {
    const directory = workspace(t);
    setup(directory);
    expect(generate(directory, 'r1', ['--book-version', '1.0.0']).status).toBe(0);
    const copy = readRegistry(directory).copies[0]!;
    // The next version uses the variations of copy r1 as its original text, without `original: true`.
    const next = fourPoints.map((point) => {
      const used = copy.fingerprint.find((entry) => entry.id === point.id)!.text;
      return { ...point, original: used, texts: [...point.texts.filter((text) => text !== used), 'A new variation.'], withOriginal: false };
    });
    setup(directory, next);
    const status = run(['status', 'book.md'], directory);
    expect(status.stdout).toContain(copy.copyId);
    expect(status.stdout).toContain('1.0.0');
    expect(status.stdout).toContain('исходный текст');
  });
});

describe('generation and identification together', () => {
  test('each copy is identified after more copies, a repeated recipient, a new variation, and a new version', (t) => {
    const directory = workspace(t);
    setup(directory);
    const paths: { path: string; recipient: string }[] = [];
    const make = (recipient: string, extra: string[] = []): void => {
      const result = generate(directory, recipient, extra);
      expect(result.status, result.stderr).toBe(0);
      paths.push({ path: result.stdout.trim(), recipient });
    };
    for (const recipient of ['r1', 'r2', 'r1', 'r3']) make(recipient, ['--book-version', '1.0.0']);
    // A new variation in the configuration.
    const more = fourPoints.map((point, index) => (index === 2 ? { ...point, texts: [...point.texts, 'He laughed out loud.'] } : point));
    setup(directory, more);
    make('r4', ['--book-version', '1.1.0']);
    // A new version with a fifth control point.
    const fifth: PointFixture = { id: '5', original: 'The fire went out.', texts: ['The fire died down.', 'The embers glowed.'] };
    setup(directory, [...more, fifth]);
    for (const recipient of ['r5', 'r1']) make(recipient, ['--book-version', '2.0.0']);
    const copies = readRegistry(directory).copies;
    expect(copies).toHaveLength(paths.length);
    paths.forEach(({ path }, index) => {
      // Text form: other bytes, so the text analysis runs.
      const suspect = join(directory, `suspect-${index}.txt`);
      writeFileSync(suspect, readFileSync(path, 'utf8').replaceAll('\n', '\n\n'));
      const result = run(['identify', suspect], directory);
      expect(result.stdout, `copy ${index}`).toContain('Найдено уникальное соответствие.');
      expect(result.stdout).toContain(`Экземпляр: ${copies[index]!.copyId}`);
    });
    // Two copies glued together are not one copy.
    writeFileSync(join(directory, 'glued.txt'), `${readFileSync(paths[0]!.path, 'utf8')}\n${readFileSync(paths[5]!.path, 'utf8')}`);
    expect(run(['identify', 'glued.txt'], directory).stdout).not.toContain('Найдено уникальное соответствие.');
  });
});

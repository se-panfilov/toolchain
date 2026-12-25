import { Allocator, conflicts, type Fingerprint, type Option, randomBelow, type Space, totalCombinations } from '@reTrace/allocate';
import { escapeMarkdown, noticeFor, parseConfig } from '@reTrace/config';
import { identify } from '@reTrace/identify';
import { clean, hasMarkup, MarkupError, matchLineEnds, parseManuscript, render } from '@reTrace/markup';
import { normalizeDehyphenated, normalizeText } from '@reTrace/normalize';
import { checkBookVersion, checkRecipient, type CopyRecord, emptyRegistry, parseRegistry, serializeRegistry } from '@reTrace/registry';
import { describe, expect, test } from 'vitest';

import { configText, fourPoints, manuscriptText } from './helpers.js';

function option(text: string, original = false): Option {
  return { original, text, normalized: normalizeText(text) };
}

/** A space with `sizes[i]` options at control point i. Option 0 is the original text. */
function space(sizes: readonly number[], ids = sizes.map((_, index) => `p${index}`)): Space {
  return { ids, options: sizes.map((size, level) => Array.from({ length: size }, (_, index) => option(`point ${level} text ${index}`, index === 0))) };
}

function fp(entries: Record<string, number>, prefix = 'point'): Fingerprint {
  return new Map(Object.entries(entries).map(([id, index]) => [id, normalizeText(`${prefix} ${id.slice(1)} text ${index}`)]));
}

/** Count free combinations by brute force, for comparison with the cylinder count. */
function bruteForceFree(target: Space, registered: readonly Fingerprint[]): number {
  const allocator = new Allocator(target, registered);
  const sizes = target.options.map((options) => options.length);
  let free = 0;
  const walk = (prefix: number[]): void => {
    if (prefix.length === sizes.length) {
      if (allocator.isFree(prefix)) free++;
      return;
    }
    for (let index = 0; index < (sizes[prefix.length] ?? 0); index++) walk([...prefix, index]);
  };
  walk([]);
  return free;
}

describe('markup parsing', () => {
  test('finds control points and notice markers in any order of identifiers', () => {
    const text = 'A <!-- retrace:ct:2:start -->two<!-- retrace:ct:2:end --> B <!-- retrace:notice --> <!--retrace:ct:1:start-->one\n\nmore<!-- retrace:ct:1:end -->';
    const manuscript = parseManuscript(text);
    expect(manuscript.controlPoints.map((point) => [point.id, point.original])).toEqual([
      ['2', 'two'],
      ['1', 'one\n\nmore']
    ]);
    expect(manuscript.notices).toHaveLength(1);
  });

  test.each([
    ['<!-- retrace:ct:1:start -->x<!-- retrace:ct:1:end --><!-- retrace:ct:1:start -->y<!-- retrace:ct:1:end -->', 'повторяется'],
    ['<!-- retrace:ct:1:start -->x', 'не закрыта'],
    ['x<!-- retrace:ct:1:end -->', 'без начала'],
    ['<!-- retrace:ct:1:start -->a<!-- retrace:ct:2:start -->b<!-- retrace:ct:2:end -->c<!-- retrace:ct:1:end -->', 'Вложенные'],
    ['<!-- retrace:ct:1:start -->a<!-- retrace:ct:2:start -->b<!-- retrace:ct:1:end -->c<!-- retrace:ct:2:end -->', 'Вложенные'],
    ['<!-- retrace:ct:1:start -->   <!-- retrace:ct:1:end -->', 'не содержит текста'],
    ['<!-- retrace:ct:1:begin -->x<!-- retrace:ct:1:end -->', 'неизвестный маркер'],
    ['<!-- RETRACE:notice -->', 'неизвестный маркер'],
    ['<!-- retrace:ct:bad id:start -->', 'неизвестный маркер'],
    ['<!-- retrace:ct:1:start -->x<!-- retrace:notice --><!-- retrace:ct:1:end -->', 'внутри КТ'],
    ['<!-- retrace:notice', 'не закрыт'],
    ['<!--- retrace:ct:1:start -->x<!-- retrace:ct:1:end -->', 'неизвестный маркер'],
    ['<!-- retrace_ct:1:start -->', 'неизвестный маркер']
  ])('rejects malformed markup %#', (text, message) => {
    expect(() => parseManuscript(text)).toThrow(MarkupError);
    expect(() => parseManuscript(text)).toThrow(message);
  });

  test('render replaces control points, removes markers, and keeps other text', () => {
    const manuscript = parseManuscript('Start <!-- retrace:ct:x:start -->old<!-- retrace:ct:x:end --> end.\n<!-- retrace:notice -->\n<!-- other comment -->');
    const result = render(manuscript, new Map([['x', 'new']]), 'NOTICE');
    expect(result.text).toBe('Start new end.\nNOTICE\n<!-- other comment -->');
    expect(result.text.slice(result.places[0]?.start, result.places[0]?.end)).toBe('new');
    expect(render(manuscript, new Map([['x', 'new']]), undefined).text).toBe('Start new end.\n\n<!-- other comment -->');
  });

  test('render refuses markup that a replacement brings in', () => {
    const manuscript = parseManuscript('<!-- retrace:ct:x:start -->old<!-- retrace:ct:x:end -->');
    expect(() => render(manuscript, new Map([['x', '<!-- retrace:notice -->']]), undefined)).toThrow('разметку retrace');
  });

  test('clean keeps the original texts', () => {
    const manuscript = parseManuscript(manuscriptText(fourPoints));
    const text = clean(manuscript);
    expect(hasMarkup(text)).toBe(false);
    for (const point of fourPoints) expect(text).toContain(point.original);
  });

  test('matchLineEnds follows the manuscript line ends', () => {
    expect(matchLineEnds('a\r\nb\r\n', 'x\ny')).toBe('x\r\ny');
    expect(matchLineEnds('a\nb\n', 'x\ny')).toBe('x\ny');
  });
});

describe('configuration', () => {
  test('reads the example structure', () => {
    const config = parseConfig(configText(fourPoints));
    expect(config.notice).toBe('This copy is for {{recipient}} only.');
    expect([...config.controlPoints.keys()]).toEqual(['1', '2', '3', '4']);
    expect(config.controlPoints.get('1')).toHaveLength(4);
  });

  test('reads numeric keys and folded notice text', () => {
    const config = parseConfig('schemaVersion: 1\nnotice: >\n  Made for {{recipient}}\n  only.\ncontrolPoints:\n  1:\n    - text: "One"\n    - text: "Two"\n');
    expect(config.notice).toBe('Made for {{recipient}} only.');
    expect(config.controlPoints.get('1')).toEqual([
      { original: false, text: 'One' },
      { original: false, text: 'Two' }
    ]);
  });

  test.each([
    ['schemaVersion: 2\ncontrolPoints:\n  1:\n    - original: true\n', 'schemaVersion'],
    ['schemaVersion: 1\n', 'хотя бы одну'],
    ['schemaVersion: 1\nextra: 1\ncontrolPoints:\n  1:\n    - original: true\n', 'неизвестное поле extra'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - original: false\n', 'original: true'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - original: true\n    - original: true\n', 'повторно'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - text: "Same text."\n    - text: "Same  text."\n', 'уже есть'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - text: ""\n', 'пуст'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - text: "x <!-- retrace:notice -->"\n', 'разметку'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - text: "x"\n      original: true\n', 'ожидается'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - original: true\n  1:\n    - text: "x"\n', 'YAML'],
    ['schemaVersion: 1\ncontrolPoints:\n  1: &a\n    - text: "x"\n  2: *a\n', 'alias'],
    ['schemaVersion: 1\ncontrolPoints:\n  1:\n    - text: !!binary aGVsbG8=\n', 'теги'],
    ['schemaVersion: !!int 1\ncontrolPoints:\n  1:\n    - text: "x"\n', 'теги'],
    ['schemaVersion: 1\ncontrolPoints:\n  "bad id":\n    - text: "x"\n', 'идентификатор'],
    ['schemaVersion: 1\ncontrolPoints: [\n', 'YAML'],
    ['schemaVersion: 1\nnotice: "a\u202Eb"\ncontrolPoints:\n  1:\n    - text: "x"\n', 'невидимые'],
    ['schemaVersion: 1\ncontrolPoints:\n  1: []\n', 'непустой список']
  ])('rejects an invalid configuration %#', (text, message) => {
    expect(() => parseConfig(text)).toThrow(message);
  });

  test('the notice escapes Markdown and HTML in the recipient', () => {
    expect(noticeFor('For {{recipient}}.', 'Reader <a@b.c>')).toBe('For Reader \\<a@b.c\\>.');
    expect(noticeFor('For {{recipient}}.', '<!-- retrace:notice -->')).not.toContain('<!--');
    expect(escapeMarkdown('*[x](y)*')).toBe('\\*\\[x\\](y)\\*');
  });
});

describe('registry', () => {
  const record: CopyRecord = {
    copyId: '0a1b2c3d',
    recipient: 'reader-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    bookVersion: '1.0.0',
    sourceHash: 'a'.repeat(64),
    configHash: 'b'.repeat(64),
    outputHash: 'c'.repeat(64),
    output: 'book-reader-1.md',
    status: 'issued',
    fingerprint: [{ id: '1', text: 'Text.', original: 'Original.', before: 'Before ', after: ' after' }]
  };

  test('round trip of a valid registry', () => {
    const registry = { ...emptyRegistry(), copies: [record] };
    expect(parseRegistry(serializeRegistry(registry))).toEqual(registry);
  });

  test.each([
    ['{', 'некорректный JSON'],
    ['[]', 'ожидается объект'],
    ['{"format":"other","schemaVersion":1,"copies":[]}', 'не реестр'],
    ['{"format":"tx-retrace-registry","schemaVersion":9,"copies":[]}', 'Несовместимая'],
    ['{"format":"tx-retrace-registry","schemaVersion":1,"copies":{}}', 'массивом'],
    ['{"format":"tx-retrace-registry","schemaVersion":1,"copies":[],"x":1}', 'неизвестное поле']
  ])('rejects a damaged registry %#', (text, message) => {
    expect(() => parseRegistry(text)).toThrow(message);
  });

  test.each<[Partial<CopyRecord> & Record<string, unknown>, string]>([
    [{ copyId: 'XYZ' }, 'copyId'],
    [{ createdAt: 'yesterday' }, 'createdAt'],
    [{ sourceHash: 'abc' }, 'sourceHash'],
    [{ status: 'done' as never }, 'status'],
    [{ fingerprint: [] }, 'fingerprint'],
    [{ recipient: 'a\nb' }, 'recipient'],
    [{ extra: 1 }, 'неизвестное поле']
  ])('rejects an invalid record %#', (change, message) => {
    const text = JSON.stringify({ ...emptyRegistry(), copies: [{ ...record, ...change }] });
    expect(() => parseRegistry(text)).toThrow(message);
  });

  test('rejects repeated copy identifiers', () => {
    expect(() => parseRegistry(JSON.stringify({ ...emptyRegistry(), copies: [record, record] }))).toThrow('повторяется');
  });

  test('checks recipients and book versions', () => {
    expect(checkRecipient('  Reader One <one@example.com> ')).toBe('Reader One <one@example.com>');
    expect(() => checkRecipient('')).toThrow('пуст');
    expect(() => checkRecipient('a\nb')).toThrow('одной строкой');
    expect(() => checkRecipient('a\u202Eb')).toThrow('невидимых');
    expect(() => checkRecipient('x'.repeat(257))).toThrow('256');
    expect(checkBookVersion('1.2.0')).toBe('1.2.0');
    expect(() => checkBookVersion('1 2')).toThrow('Версия');
  });
});

describe('normalization', () => {
  test('makes typographic variants equal', () => {
    const plain = normalizeText('"Hello" - she said... It\'s   fine.\nNext line.');
    expect(normalizeText('\u201CHello\u201D\u00A0\u2014 she said\u2026 It\u2019s fine. Next\u00A0line.')).toBe(plain);
    expect(normalizeText('\u00ABHello\u00BB \u2013 she said... It`s fine.\r\n\r\nNext line.')).toBe(plain);
    expect(normalizeText('*"Hello"* -- she said... It\'s fine. Next line.')).toBe(plain);
    expect(normalizeText('caf\u00E9')).toBe(normalizeText('cafe\u0301'));
    expect(normalizeText('soft\u00ADhy\u200Bphen')).toBe('softhyphen');
  });

  test('keeps different words different', () => {
    expect(normalizeText('She crossed her arms.')).not.toBe(normalizeText('She crossed her legs.'));
    expect(normalizeText('He smiled.')).not.toBe(normalizeText('he smiled.'));
  });

  test('joins words hyphenated at a line end only in the dehyphenated form', () => {
    expect(normalizeDehyphenated('a hori-\nzon')).toBe('a horizon');
    expect(normalizeText('a hori-\nzon')).toBe('a hori- zon');
  });
});

describe('combination counting and selection', () => {
  test('counts the formula N = product of variation counts', () => {
    expect(totalCombinations(space([2, 2, 2, 2]))).toBe(16n);
    expect(totalCombinations(space([4, 4, 4, 4]))).toBe(256n);
    expect(totalCombinations(space([6, 6, 6, 6]))).toBe(1296n);
    expect(totalCombinations(space([4, 4, 4, 4, 4]))).toBe(1024n);
    expect(new Allocator(space([4, 4, 4, 4]), []).capacity()).toEqual({ total: 256n, reserved: 1n, used: 0n, blocked: 0n, remaining: 255n });
  });

  test('has no reserved combination when a control point has no original option', () => {
    const target = space([3, 2]);
    const withoutOriginal: Space = { ids: target.ids, options: [target.options[0] ?? [], (target.options[1] ?? []).map((item) => ({ ...item, original: false }))] };
    expect(new Allocator(withoutOriginal, []).capacity().remaining).toBe(6n);
  });

  test('counting stays fast for many partial fingerprints', () => {
    const sizes = Array.from({ length: 20 }, () => 3);
    const registered: Fingerprint[] = [];
    for (let a = 0; a < 20; a++) for (let b = a + 1; b < 20; b += 3) registered.push(fp({ [`p${a}`]: (a + b) % 3, [`p${b}`]: (a * b) % 3 }));
    const started = Date.now();
    const capacity = new Allocator(space(sizes), registered).capacity();
    expect(Date.now() - started).toBeLessThan(5000);
    expect(capacity.remaining).toBeGreaterThan(0n);
    expect(capacity.remaining).toBeLessThan(capacity.total);
  });

  test('large spaces use big integers', () => {
    const capacity = new Allocator(space(Array.from({ length: 40 }, () => 10)), []).capacity();
    expect(capacity.total).toBe(10n ** 40n);
    expect(capacity.remaining).toBe(10n ** 40n - 1n);
  });

  test('the cylinder count agrees with brute force for partial and complete fingerprints', () => {
    const target = space([3, 2, 4]);
    const registered = [fp({ p0: 1, p1: 0, p2: 3 }), fp({ p0: 2, p2: 1 }), fp({ p1: 1 }), fp({ p0: 1, p1: 0, p2: 3 }), fp({ p9: 1 }), new Map([['p0', 'unknown text']])];
    const allocator = new Allocator(target, registered);
    expect(allocator.capacity().remaining).toBe(BigInt(bruteForceFree(target, registered)));
    // Fingerprint {p1: 1} blocks 12 combinations, {p0: 2, p2: 1} adds 1, the complete one adds 1, the reserved one adds 1.
    expect(allocator.capacity()).toMatchObject({ total: 24n, used: 1n, blocked: 14n, remaining: 9n });
  });

  test('random spaces: counting, unranking, and selection agree with brute force', () => {
    for (let round = 0; round < 40; round++) {
      const sizes = Array.from({ length: 1 + Number(randomBelow(4n)) }, () => 1 + Number(randomBelow(4n)));
      const target = space(sizes);
      const registered = Array.from({ length: Number(randomBelow(8n)) }, () => {
        const entries: Record<string, number> = {};
        sizes.forEach((size, level) => {
          if (randomBelow(3n) !== 0n) entries[`p${level}`] = Number(randomBelow(BigInt(size)));
        });
        return fp(entries);
      });
      const allocator = new Allocator(target, registered);
      const free = bruteForceFree(target, registered);
      expect(allocator.capacity().remaining).toBe(BigInt(free));
      const selected = allocator.select();
      if (free === 0) expect(selected).toBeUndefined();
      else {
        expect(selected && allocator.isFree(selected)).toBe(true);
        const seen = new Set<string>();
        for (let index = 0; index < free; index++) {
          const combination = allocator.unrank(BigInt(index));
          expect(allocator.isFree(combination)).toBe(true);
          seen.add(combination.join(','));
        }
        expect(seen.size).toBe(free);
      }
    }
  });

  test('selection terminates with one free combination left', () => {
    const target = space([2, 2]);
    // Reserved: [0,0]. Registered: [0,1] and [1,0]. Only [1,1] is free.
    const allocator = new Allocator(target, [fp({ p0: 0, p1: 1 }), fp({ p0: 1, p1: 0 })]);
    expect(allocator.capacity().remaining).toBe(1n);
    expect(allocator.select()).toEqual([1, 1]);
    expect(new Allocator(target, [fp({ p0: 0, p1: 1 }), fp({ p0: 1, p1: 0 }), fp({ p0: 1, p1: 1 })]).select()).toBeUndefined();
  });

  test('large spaces select by sampling free combinations', () => {
    const target = space(Array.from({ length: 12 }, () => 4));
    const allocator = new Allocator(target, [fp({ p0: 1 }), fp({ p1: 2 })]);
    for (let i = 0; i < 5; i++) {
      const selected = allocator.select();
      expect(selected && allocator.isFree(selected)).toBe(true);
    }
  });

  test('selection prefers combinations far from registered ones', () => {
    const target = space([4, 4, 4, 4]);
    const registered = [fp({ p0: 1, p1: 1, p2: 1, p3: 1 })];
    for (let i = 0; i < 10; i++) {
      const selected = new Allocator(target, registered).select() ?? [];
      // The best distance is 4 to the registered and 4 to the reserved original: no option 0 or 1.
      expect(selected.every((index) => index >= 2)).toBe(true);
    }
  });

  test('conflict needs a common control point and equal texts there', () => {
    expect(conflicts(new Map([['1', 'a']]), new Map([['2', 'a']]))).toBe(false);
    expect(
      conflicts(
        new Map([['1', 'a']]),
        new Map([
          ['1', 'a'],
          ['2', 'b']
        ])
      )
    ).toBe(true);
    expect(conflicts(new Map([['1', 'a']]), new Map([['1', 'b']]))).toBe(false);
  });
});

describe('fingerprint matching', () => {
  function record(copyId: string, texts: Record<string, string>): CopyRecord {
    return {
      copyId,
      recipient: copyId,
      createdAt: '2026-01-01T00:00:00.000Z',
      bookVersion: null,
      sourceHash: 'a'.repeat(64),
      configHash: 'b'.repeat(64),
      outputHash: 'c'.repeat(64),
      output: `${copyId}.md`,
      status: 'issued',
      fingerprint: Object.entries(texts).map(([id, text]) => ({ id, text, original: `Original ${id}.`, before: `Context before point ${id}. `, after: ` Context after point ${id}.` }))
    };
  }
  const document = (texts: Record<string, string>): string =>
    Object.entries(texts)
      .map(([id, text]) => `Context before point ${id}. ${text} Context after point ${id}.`)
      .join('\n\n');
  const a = record('aaaaaaaa', { '1': 'Alpha one.', '2': 'Alpha two.', '3': 'Alpha three.' });
  const b = record('bbbbbbbb', { '1': 'Beta one.', '2': 'Alpha two.', '3': 'Beta three.' });

  test('a complete match is unique', () => {
    const analysis = identify(document({ '1': 'Alpha one.', '2': 'Alpha two.', '3': 'Alpha three.' }), [a, b]);
    expect(analysis.verdict).toBe('unique');
    expect(analysis.candidates[0]?.record.copyId).toBe('aaaaaaaa');
  });

  test('a damaged copy gives a partial match, not a confirmed one', () => {
    const analysis = identify(document({ '1': 'Alpha one.', '2': 'Something else.', '3': 'Gone.' }), [a, b]);
    expect(analysis.verdict).toBe('partial');
    expect(analysis.candidates[0]).toMatchObject({ matched: 1, total: 3 });
  });

  test('equal evidence for two copies is ambiguous', () => {
    expect(identify(document({ '1': 'Removed.', '2': 'Alpha two.', '3': 'Removed.' }), [a, b]).verdict).toBe('multiple');
  });

  test('mixed variations are contradictory', () => {
    const analysis = identify(document({ '1': 'Alpha one.', '2': 'Alpha two.', '3': 'Beta three.' }), [a, b]);
    expect(analysis.verdict).toBe('contradictory');
  });

  test('original texts are reported as conflicts', () => {
    const analysis = identify(document({ '1': 'Original 1.', '2': 'Original 2.', '3': 'Original 3.' }), [a, b]);
    expect(analysis.verdict).toBe('none');
  });

  test('a phrase outside its context is not a match', () => {
    const analysis = identify('Unrelated text. Alpha one. Alpha two. Alpha three. More unrelated text.', [a]);
    expect(analysis.verdict).toBe('none');
    expect(identify('Unrelated text.', [a]).verdict).toBe('none');
  });

  test('page numbers and running heads between the context and the variation keep the match', () => {
    const text = document({ '1': 'Alpha one.', '2': 'Alpha two.', '3': 'Alpha three.' }).replace('Context before point 2.', 'Context before point 2.\n17\n\fBook Title\n');
    expect(identify(text, [a, b]).verdict).toBe('unique');
  });

  test('a variation inside a longer variation is not a match for the shorter one', () => {
    const short = record('cccccccc', { '1': 'He smiled.' });
    const long = record('dddddddd', { '1': 'He smiled. And he turned away.' });
    const analysis = identify(document({ '1': 'He smiled. And he turned away.' }), [short, long]);
    expect(analysis.verdict).toBe('unique');
    expect(analysis.candidates[0]?.record.copyId).toBe('dddddddd');
    expect(identify(document({ '1': 'He smiled.' }), [short, long]).verdict).toBe('unique');
  });

  test('typographic changes keep the match', () => {
    const text = document({ '1': 'Alpha one.', '2': 'Alpha two.', '3': 'Alpha three.' }).replace(/ /g, '\u00A0').replace(/\./g, '.\n');
    expect(identify(text, [a, b]).verdict).toBe('unique');
  });
});

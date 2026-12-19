import { chmodSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  bumpVersion,
  changedFields,
  checkMetadataUpdate,
  defaultLanguage,
  defaultRights,
  emptyFields,
  fieldProblem,
  graphemes,
  isIsoDate,
  isLanguageTag,
  isSemver,
  isUuidIdentifier,
  type MetadataFields,
  newIdentifier,
  parseBump,
  parseMetadata,
  parseRebookConfig,
  prepareMetadataUpdate,
  renderMetadata,
  updateMetadataFile,
  updateMetadataText,
  writeNewFile
} from '@reBook/metadata';
import { expect, test, type TestContext } from 'vitest';

function workspace(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'tx-rebook-metadata-test-'));
  t.onTestFinished(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}

const fields: MetadataFields = { title: 'Sample title', author: 'Sample author', lang: defaultLanguage, description: 'Sample description', rights: defaultRights };

test('new identifiers are random UUID version 4 values in the urn:uuid form', () => {
  const first = newIdentifier();
  const second = newIdentifier();
  expect(first).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(first).not.toBe(second);
  expect(isUuidIdentifier(first)).toBe(true);
  expect(isUuidIdentifier('urn:isbn:9780000000000')).toBe(false);
});

test('versions use SemVer and dates are real calendar dates', () => {
  for (const value of ['0.1.0', '1.2.3-beta.1', '1.2.3+build.7']) expect(isSemver(value)).toBe(true);
  for (const value of ['1.2', 'v1.2.3', '01.2.3', '1.2.3 ', '1.2.3/x']) expect(isSemver(value)).toBe(false);
  expect(isIsoDate('2024-02-29')).toBe(true);
  expect(isIsoDate('2023-02-29')).toBe(false);
  expect(isIsoDate('2024-13-01')).toBe(false);
  expect(isIsoDate('24-01-01')).toBe(false);
  expect(isLanguageTag('ru-RU')).toBe(true);
  expect(isLanguageTag('en')).toBe(true);
  expect(isLanguageTag('ru_RU')).toBe(false);
});

test('field checks reject control characters, line breaks, and missing required values', () => {
  expect(fieldProblem('title', '')).toMatch(/обязательное/);
  expect(fieldProblem('author', '')).toMatch(/обязательное/);
  expect(fieldProblem('description', '')).toBeUndefined();
  expect(fieldProblem('title', 'a\nb')).toMatch(/управляющие/);
  expect(fieldProblem('title', 'a b')).toMatch(/управляющие/);
  expect(fieldProblem('title', 'a‮b')).toMatch(/управляющие/);
  expect(fieldProblem('lang', 'Russian')).toMatch(/код языка/);
  expect(fieldProblem('title', 'x'.repeat(501))).toMatch(/не длиннее/);
  expect(graphemes('👨‍👩‍👧é')).toHaveLength(2);
});

test('the metadata template quotes values and keeps empty optional fields as comments', () => {
  const text = renderMetadata({ ...fields, title: 'Title: "quoted" # not a comment', description: '' }, 'urn:uuid:2ec0dbf3-baf9-419d-b7e4-525e7d2af23f');
  expect(text).toContain('title: "Title: \\"quoted\\" # not a comment"');
  expect(text).toContain('# description: ""');
  expect(text).toContain('# subtitle: ""');
  expect(text).toContain('lang: "ru-RU"');
  expect(text).toContain('rights: "Unpublished manuscript. All rights reserved."');
  expect(text).toContain('date: ""\nversion: ""');
  expect(text).toContain('    text: "urn:uuid:2ec0dbf3-baf9-419d-b7e4-525e7d2af23f"');
  expect(text).toContain('ibooks:\n  version: ""');
  expect(() => renderMetadata({ ...fields, title: 'a\nb: c' }, newIdentifier())).toThrow(/управляющие/);
  expect(() => renderMetadata(fields, 'not-a-uuid')).toThrow(/identifier/);
});

test('a new file never replaces an existing file or follows a link', (t) => {
  const directory = workspace(t);
  const path = join(directory, 'metadata.yaml');
  writeNewFile(path, 'title: "a"\n');
  expect(readFileSync(path, 'utf8')).toBe('title: "a"\n');
  expect(() => {
    writeNewFile(path, 'title: "b"\n');
  }).toThrow(/уже существует/);
  expect(readFileSync(path, 'utf8')).toBe('title: "a"\n');
  const victim = join(directory, 'victim.txt');
  const link = join(directory, 'link.yaml');
  symlinkSync(victim, link);
  expect(() => {
    writeNewFile(link, 'x');
  }).toThrow(/уже существует/);
  expect(readdirSync(directory).sort()).toEqual(['link.yaml', 'metadata.yaml']);
});

const sample = ['title: "Book"', 'date: ""', 'version: "0.1.0"', '# version: "ignored comment"', 'ibooks:', '  # nested comment', '  version: "0.1.0"', '  other: "kept"', 'subject: []', ''].join(
  '\n'
);

test('the update changes only top-level version, date, and ibooks.version', () => {
  const next = updateMetadataText(sample, { version: '0.2.0', date: '2024-05-06' });
  expect(next).toBe(
    ['title: "Book"', 'date: "2024-05-06"', 'version: "0.2.0"', '# version: "ignored comment"', 'ibooks:', '  # nested comment', '  version: "0.2.0"', '  other: "kept"', 'subject: []', ''].join('\n')
  );
  expect(updateMetadataText(sample, { date: '2024-05-06' })).toContain('  version: "0.1.0"');
  expect(updateMetadataText(sample.replaceAll('\n', '\r\n'), { version: '1.0.0' })).toContain('version: "1.0.0"\r\n');
  expect(() => updateMetadataText('title: "a"\n', { version: '1.0.0' })).toThrow(/version/);
  expect(() => updateMetadataText('title: "a"\n', { date: '2024-01-01' })).toThrow(/date/);
  // A nested key outside ibooks stays as it is.
  expect(updateMetadataText('other:\n  version: "x"\nversion: ""\n', { version: '1.0.0' })).toBe('other:\n  version: "x"\nversion: "1.0.0"\n');
});

test('the update leaves nested sections and block scalars unchanged', () => {
  const source = [
    'title: "Book"',
    'version: "1.0.0"',
    'date: "2024-01-01"',
    'description: |',
    '  Text.',
    '  ibooks:',
    '    version: "1.0.0"',
    'version-notes: >-',
    '  version: "1.0.0"',
    'custom:',
    '  ibooks:',
    '    version: "1.0.0"',
    'ibooks:',
    '  version: "1.0.0"',
    '  nested:',
    '    version: "1.0.0"',
    '  text: |',
    '    version: "1.0.0"',
    ''
  ].join('\n');
  const next = updateMetadataText(source, { version: '1.1.0' });
  const changed = next.split('\n').filter((line, index) => line !== source.split('\n')[index]);
  expect(changed).toEqual(['version: "1.1.0"', '  version: "1.1.0"']);
  expect(next.split('\n')[13]).toBe('  version: "1.1.0"');
});

test('the update refuses repeated keys and values that one line cannot hold', () => {
  expect(() => updateMetadataText('version: "1"\nversion: "2"\n', { version: '3.0.0' })).toThrow(/несколько раз/);
  expect(() => updateMetadataText('version: |\n  1.0.0\n', { version: '3.0.0' })).toThrow(/неподдерживаемую форму/);
  expect(() => updateMetadataText('version: "1"\nibooks:\n  version: "1"\n  version: "1"\n', { version: '3.0.0' })).toThrow(/несколько раз/);
  expect(() => updateMetadataText('version: "1"\nibooks:\n  version: "1"\nibooks:\n  other: "x"\n', { date: '2024-01-01' })).toThrow(/несколько раз/);
  expect(() => updateMetadataText('date: !!str 2024-01-01\n', { date: '2024-02-02' })).toThrow(/неподдерживаемую форму/);
  expect(() => updateMetadataText('version: "1"\nibooks:\n  version: &v "1"\n', { version: '3.0.0' })).toThrow(/ibooks\.version/);
});

test('the rebook config block reads build settings and lets CLI parameters win later', () => {
  expect(parseRebookConfig('title: "Book"\n')).toEqual({});
  const full = [
    'title: "Book"',
    'rebook:',
    '  input: "book.md"',
    "  output: 'out dir'",
    '  cover: cover.jpg # comment',
    '  css: ""',
    '  css-mode: override',
    '  reference-doc: ~',
    '  formats: epub,pdf',
    '  mode: production',
    '  typograf-rules: null',
    '  typograf-profile: default',
    ''
  ].join('\n');
  expect(parseRebookConfig(full)).toEqual({
    input: 'book.md',
    output: 'out dir',
    cover: 'cover.jpg',
    cssMode: 'override',
    formats: 'epub,pdf',
    mode: 'production',
    typografProfile: 'default'
  });
  expect(() => parseRebookConfig('rebook:\n  unknown-field: "x"\n')).toThrow(/Неизвестное поле rebook\.unknown-field/);
  expect(() => parseRebookConfig('rebook:\n  input: "a"\n  input: "b"\n')).toThrow(/указано повторно/);
  expect(() => parseRebookConfig('rebook: "x"\n')).toThrow(/без значения/);
  expect(() => parseRebookConfig('rebook:\n  input: |\n    a\n')).toThrow(/неподдерживаемую форму/);
  expect(() => parseRebookConfig('rebook:\n  nested:\n    input: "a"\n')).toThrow(/Неизвестное поле rebook\.nested/);
  expect(() => parseRebookConfig('rebook:\n  input:\n    - "a"\n')).toThrow(/один уровень вложенности/);
  expect(() => parseRebookConfig('rebook:\n  input: "a"\nrebook:\n  output: "b"\n')).toThrow(/указано несколько раз/);
});

const metaString = (text: string): { t: string; c: unknown[] } => ({ t: 'MetaInlines', c: [{ t: 'Str', c: text }] });

test('the Pandoc comparison ignores only version, date, and ibooks.version', () => {
  const before = { title: metaString('T'), version: metaString('1'), date: metaString('a'), ibooks: { t: 'MetaMap', c: { version: metaString('1'), x: metaString('y') } } };
  const after = { title: metaString('T'), version: metaString('2'), date: metaString('b'), ibooks: { t: 'MetaMap', c: { version: metaString('2'), x: metaString('y') } } };
  expect(changedFields(before, after)).toEqual([]);
  expect(changedFields(before, { ...after, title: metaString('U') })).toEqual(['title']);
  expect(changedFields(before, { ...after, ibooks: { t: 'MetaMap', c: { version: metaString('2'), x: metaString('z') } } })).toEqual(['ibooks']);
  expect(changedFields(before, { ...after, extra: metaString('e') })).toEqual(['extra']);
});

test('a prepared update leaves the original until the commit', (t) => {
  const directory = workspace(t);
  const path = join(directory, 'metadata.yaml');
  writeFileSync(path, sample);
  const update = prepareMetadataUpdate(path, sample, { version: '0.5.0' });
  expect(readFileSync(path, 'utf8')).toBe(sample);
  expect(readFileSync(update.temporary, 'utf8')).toContain('version: "0.5.0"');
  rmSync(update.temporary);
  expect(checkMetadataUpdate(path, sample).text).toBe(sample);
  expect(() => checkMetadataUpdate(path, 'other')).toThrow(/изменился/);
});

test('the file update is atomic, keeps the mode, and stops after a concurrent change', (t) => {
  const directory = workspace(t);
  const path = join(directory, 'metadata.yaml');
  writeFileSync(path, sample);
  chmodSync(path, 0o640);
  updateMetadataFile(path, sample, { version: '0.3.0' });
  expect(readFileSync(path, 'utf8')).toContain('version: "0.3.0"');
  if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o640);
  expect(readdirSync(directory)).toEqual(['metadata.yaml']);
  expect(() => {
    updateMetadataFile(path, sample, { version: '0.4.0' });
  }).toThrow(/изменился/);
  expect(readFileSync(path, 'utf8')).toContain('version: "0.3.0"');
});

test('the file update refuses links that a rename would break', (t) => {
  const directory = workspace(t);
  const real = join(directory, 'real.yaml');
  writeFileSync(real, sample);
  const link = join(directory, 'link.yaml');
  symlinkSync(real, link);
  expect(() => {
    updateMetadataFile(link, sample, { version: '1.0.0' });
  }).toThrow(/символическая ссылка/);
  const hard = join(directory, 'hard.yaml');
  linkSync(real, hard);
  expect(() => {
    updateMetadataFile(hard, sample, { version: '1.0.0' });
  }).toThrow(/жёсткие ссылки/);
  expect(readFileSync(real, 'utf8')).toBe(sample);
});

const str = (text: string): { t: string; c: unknown[] } => ({
  t: 'MetaInlines',
  c: text.split(' ').flatMap((word, index) => (index ? [{ t: 'Space' }, { t: 'Str', c: word }] : [{ t: 'Str', c: word }]))
});

test('Pandoc JSON gives title, version, identifiers, and empty fields', () => {
  const meta = {
    title: str('My Book'),
    subtitle: { t: 'MetaString', c: '' },
    version: str('1.0.0'),
    date: { t: 'MetaInlines', c: [] },
    lang: str('en-US'),
    ibooks: { t: 'MetaMap', c: { version: str('1.0.0') } },
    creator: { t: 'MetaList', c: [{ t: 'MetaMap', c: { role: str('author'), text: { t: 'MetaInlines', c: [] } } }] },
    subject: { t: 'MetaList', c: [] },
    identifier: { t: 'MetaList', c: [{ t: 'MetaMap', c: { scheme: str('URN'), text: str('urn:uuid:2ec0dbf3-baf9-419d-b7e4-525e7d2af23f') } }] }
  };
  const parsed = parseMetadata(JSON.stringify({ meta, blocks: [] }));
  expect(parsed.title).toBe('My Book');
  expect(parsed.version).toBe('1.0.0');
  expect(parsed.ibooksVersion).toBe('1.0.0');
  expect(parsed.lang).toBe('en-US');
  expect(parsed.identifiers).toEqual([{ text: 'urn:uuid:2ec0dbf3-baf9-419d-b7e4-525e7d2af23f', scheme: 'URN' }]);
  expect(parsed.empty.sort()).toEqual(['creator[1].text', 'date', 'subtitle']);
  expect(emptyFields({ subject: { t: 'MetaList', c: [] }, flag: { t: 'MetaBool', c: false } })).toEqual([]);
  expect(
    emptyFields({
      title: str('T'),
      rebook: { t: 'MetaMap', c: { css: { t: 'MetaString', c: '' }, output: { t: 'MetaString', c: '' } } }
    })
  ).toEqual([]);
  expect(() => parseMetadata('not json')).toThrow(/некорректный/);
});

test('a title list uses the main title, and quotes stay in the text', () => {
  const quoted = { t: 'MetaInlines', c: [{ t: 'Quoted', c: [{ t: 'DoubleQuote' }, [{ t: 'Str', c: 'Main' }]] }] };
  const meta = {
    title: {
      t: 'MetaList',
      c: [
        { t: 'MetaMap', c: { type: str('subtitle'), text: str('Sub') } },
        { t: 'MetaMap', c: { type: str('main'), text: quoted } }
      ]
    }
  };
  expect(parseMetadata(JSON.stringify({ meta })).title).toBe('“Main”');
});

test('bumpVersion follows the npm increment rules', () => {
  expect(bumpVersion('1.0.29', 'patch')).toBe('1.0.30');
  expect(bumpVersion('1.0.29', 'minor')).toBe('1.1.0');
  expect(bumpVersion('1.0.29', 'major')).toBe('2.0.0');
  expect(bumpVersion('1.2.3+build.5', 'patch')).toBe('1.2.4');
  // A prerelease moves to its release first.
  expect(bumpVersion('1.2.3-beta.1', 'patch')).toBe('1.2.3');
  expect(bumpVersion('1.3.0-rc.1', 'minor')).toBe('1.3.0');
  expect(bumpVersion('1.3.1-rc.1', 'minor')).toBe('1.4.0');
  expect(bumpVersion('2.0.0-rc.1', 'major')).toBe('2.0.0');
  expect(bumpVersion('2.1.0-rc.1', 'major')).toBe('3.0.0');
  // Large numbers do not lose precision.
  expect(bumpVersion('9007199254740993.0.0', 'patch')).toBe('9007199254740993.0.1');
  expect(() => bumpVersion('1.2', 'patch')).toThrow('Некорректная версия книги');
});

test('parseBump accepts only major, minor, and patch', () => {
  expect(parseBump('minor')).toBe('minor');
  expect(() => parseBump('Patch')).toThrow('--bump');
  expect(() => parseBump('')).toThrow('--bump');
});

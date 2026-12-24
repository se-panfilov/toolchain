import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const defaultLanguage = 'ru-RU';
export const defaultRights = 'Unpublished manuscript. All rights reserved.';
export const metadataLimit = 1024 * 1024;

const semverPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/;
const languagePattern = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/;
const uuidPattern = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Control, format, and line separator characters can break YAML or terminal output.
const unsafeText = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** User-visible characters. Emoji sequences and combined letters count as one character. */
export function graphemes(value: string): string[] {
  return Array.from(segmenter.segment(value), (part) => part.segment);
}

export function isSemver(value: string): boolean {
  return value.length <= 64 && semverPattern.test(value);
}

/** A calendar date in the YYYY-MM-DD form. */
export function isIsoDate(value: string): boolean {
  const match = datePattern.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day;
}

export function isLanguageTag(value: string): boolean {
  return value.length <= 35 && languagePattern.test(value);
}

/** A SemVer increment for the book version. */
export type Bump = 'major' | 'minor' | 'patch';
export const bumps: readonly Bump[] = ['major', 'minor', 'patch'];
/** The --book-date value that selects the current local date. */
export const autoDate = 'auto';

export function parseBump(value: string): Bump {
  if ((bumps as readonly string[]).includes(value)) return value as Bump;
  throw new Error(`--bump: укажите ${bumps.join(', ')}.`);
}

/**
 * Increment a SemVer version with the npm rules. Build metadata is removed. A prerelease version moves
 * to its release first: 1.2.3-beta.1 becomes 1.2.3 for patch, 1.3.0-rc.1 becomes 1.3.0 for minor,
 * and 2.0.0-rc.1 becomes 2.0.0 for major.
 */
export function bumpVersion(version: string, bump: Bump): string {
  const match = semverPattern.exec(version);
  if (!match) throw new Error(`Некорректная версия книги: ${version}. Нужен формат SemVer, например 1.2.3.`);
  const [major, minor, patch] = [BigInt(match[1] ?? '0'), BigInt(match[2] ?? '0'), BigInt(match[3] ?? '0')];
  const prerelease = match[4] !== undefined;
  let next: bigint[];
  if (bump === 'major') next = prerelease && minor === 0n && patch === 0n ? [major, 0n, 0n] : [major + 1n, 0n, 0n];
  else if (bump === 'minor') next = prerelease && patch === 0n ? [major, minor, 0n] : [major, minor + 1n, 0n];
  else next = prerelease ? [major, minor, patch] : [major, minor, patch + 1n];
  const result = next.map(String).join('.');
  if (!isSemver(result)) throw new Error(`Версия книги после --bump слишком длинная: ${result}.`);
  return result;
}

export function localDate(now = new Date()): string {
  return `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * EPUB 3 requires a unique dc:identifier that stays the same between revisions of the book.
 * Without an ISBN or DOI, a random UUID in the urn:uuid form is the usual value.
 */
export function newIdentifier(): string {
  return `urn:uuid:${randomUUID()}`;
}

export function isUuidIdentifier(value: string): boolean {
  return uuidPattern.test(value);
}

export type MetadataFields = { title: string; author: string; lang: string; description: string; rights: string };
type FieldName = keyof MetadataFields;
const fieldLimits: Record<FieldName, number> = { title: 500, author: 500, lang: 35, description: 4000, rights: 1000 };
const fieldNames: Record<FieldName, string> = { title: 'Название', author: 'Автор', lang: 'Язык', description: 'Описание', rights: 'Права' };

/** Check one value for the new metadata file. Return a Russian error text, or undefined for a valid value. */
export function fieldProblem(name: FieldName, value: string): string | undefined {
  const label = fieldNames[name];
  if (unsafeText.test(value)) return `${label}: управляющие символы и переводы строк недопустимы.`;
  if (graphemes(value).length > fieldLimits[name]) return `${label}: не длиннее ${fieldLimits[name]} символов.`;
  if ((name === 'title' || name === 'author') && value === '') return `${label}: обязательное поле.`;
  if (name === 'lang' && !isLanguageTag(value)) return `${label}: нужен код языка, например ru-RU или en-US.`;
  return undefined;
}

// A JSON string is a valid YAML double-quoted scalar. The input has no control or line separator characters.
function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Make the metadata.yaml text. Empty optional fields stay as comments, because Pandoc writes
 * empty EPUB elements for empty values. The build asks for date and version later.
 */
export function renderMetadata(fields: MetadataFields, identifier: string): string {
  for (const name of Object.keys(fieldLimits) as FieldName[]) {
    const problem = fieldProblem(name, fields[name]);
    if (problem) throw new Error(problem);
  }
  if (!isUuidIdentifier(identifier)) throw new Error('Некорректный identifier.');
  const optional = (name: string, value: string): string => (value === '' ? `# ${name}: ""` : `${name}: ${quote(value)}`);
  return [
    `title: ${quote(fields.title)}`,
    '# subtitle: ""',
    '',
    'creator:',
    '  - role: author',
    `    text: ${quote(fields.author)}`,
    '',
    `lang: ${quote(fields.lang)}`,
    '',
    'date: ""',
    'version: ""',
    '',
    optional('description', fields.description),
    '',
    'subject: []',
    '',
    optional('rights', fields.rights),
    '',
    'identifier:',
    '  - scheme: URN',
    `    text: ${quote(identifier)}`,
    '',
    'ibooks:',
    '  version: ""',
    '',
    '# Build settings for tx-rebook build. Uncomment and fill in a value instead of answering its',
    '# question. A command-line parameter always overrides the matching value here.',
    '# Stylesheets cascade in this order: the built-in EPUB/HTML/FB2 stylesheet, css (shared), then',
    '# css-epub, css-html, or css-fb2 (one format only). A later file wins a tie. css-mode is extend (default:',
    '# keep the built-in stylesheet) or override (drop it). It has no effect without a custom css.',
    '# reference-doc: builtin selects the built-in DOCX template without a question.',
    '# bump (major, minor, or patch) increments the version without a question. book-date: auto',
    '# sets the current date without a question.',
    '# rebook:',
    '#   input: ""',
    '#   output: ""',
    '#   cover: ""',
    '#   css: ""',
    '#   css-epub: ""',
    '#   css-html: ""',
    '#   css-fb2: ""',
    '#   css-mode: ""',
    '#   reference-doc: ""',
    '#   formats: ""',
    '#   mode: ""',
    '#   bump: ""',
    '#   book-date: ""',
    '#   typograf-rules: ""',
    '#   typograf-profile: ""',
    ''
  ].join('\n');
}

/** Create a new file. Never replace an existing file or follow a link at the target path. */
export function writeNewFile(path: string, content: string): void {
  let directory = false;
  try {
    directory = statSync(dirname(path)).isDirectory();
  } catch {
    /* Reported below. */
  }
  if (!directory) throw new Error(`Каталог не найден: ${dirname(path)}`);
  // Write a temporary file with a random name, then link it to the target name. A hard link never
  // replaces an existing entry and never follows a link at the target, also on Windows, where the
  // wx flag follows a dangling link.
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o644 });
  try {
    linkSync(temporary, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Файл уже существует: ${path}. Существующий файл не перезаписывается.`, { cause: error });
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

// Pandoc JSON metadata values.
type MetaValue = { t?: unknown; c?: unknown };
function isMeta(value: unknown): value is MetaValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function inlineText(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((item: unknown): string => {
      if (!isMeta(item)) return '';
      const content = item.c;
      switch (item.t) {
        case 'Str':
          return typeof content === 'string' ? content : '';
        case 'Space':
        case 'SoftBreak':
        case 'LineBreak':
          return ' ';
        case 'Code':
          return Array.isArray(content) && typeof content[1] === 'string' ? content[1] : '';
        case 'Emph':
        case 'Strong':
        case 'SmallCaps':
        case 'Strikeout':
        case 'Superscript':
        case 'Subscript':
        case 'Underline':
          return inlineText(content);
        case 'Quoted': {
          if (!Array.isArray(content)) return '';
          const double = isMeta(content[0]) && content[0].t === 'DoubleQuote';
          return `${double ? '“' : '‘'}${inlineText(content[1])}${double ? '”' : '’'}`;
        }
        case 'Link':
        case 'Image':
        case 'Span':
          return Array.isArray(content) ? inlineText(content[1]) : '';
        default:
          return '';
      }
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Text of a scalar metadata value. Lists join their items. */
export function metaText(value: unknown): string {
  if (!isMeta(value)) return '';
  switch (value.t) {
    case 'MetaString':
      return typeof value.c === 'string' ? value.c.trim() : '';
    case 'MetaInlines':
      return inlineText(value.c);
    case 'MetaBlocks':
      return Array.isArray(value.c)
        ? value.c
            .map((block: unknown) => (isMeta(block) && (block.t === 'Para' || block.t === 'Plain') ? inlineText(block.c) : ''))
            .filter(Boolean)
            .join(' ')
        : '';
    case 'MetaBool':
      return value.c === true ? 'true' : 'false';
    case 'MetaList':
      return Array.isArray(value.c) ? value.c.map(metaText).filter(Boolean).join(' ') : '';
    default:
      return '';
  }
}

function mapOf(value: unknown): Record<string, unknown> | undefined {
  return isMeta(value) && value.t === 'MetaMap' && isMeta(value.c) ? value.c : undefined;
}

/** Paths of text values without content, such as `subtitle` or `creator[1].text`. */
export function emptyFields(meta: Record<string, unknown>): string[] {
  const found: string[] = [];
  const visit = (value: unknown, path: string): void => {
    if (!isMeta(value)) return;
    const map = mapOf(value);
    if (map) {
      for (const [key, item] of Object.entries(map)) visit(item, `${path}.${key}`);
    } else if (value.t === 'MetaList' && Array.isArray(value.c)) {
      value.c.forEach((item: unknown, index) => {
        visit(item, `${path}[${String(index + 1)}]`);
      });
    } else if (value.t !== 'MetaBool' && metaText(value) === '') found.push(path);
  };
  // `rebook` holds build settings, not book metadata: an unset value there is normal, not a mistake.
  for (const [key, value] of Object.entries(meta)) if (key !== 'rebook') visit(value, key);
  return found;
}

export type Identifier = { text: string; scheme: string };
export type BookMetadata = {
  title: string;
  version: string;
  ibooksVersion: string | undefined;
  date: string;
  lang: string;
  identifiers: Identifier[];
  empty: string[];
  /** The Pandoc metadata map, for a comparison before and after an update. */
  raw: Record<string, unknown>;
};

function identifiers(value: unknown): Identifier[] {
  const result: Identifier[] = [];
  const visit = (node: unknown): void => {
    if (!isMeta(node)) return;
    const map = mapOf(node);
    if (map) {
      const text = metaText(map.text);
      if (text) result.push({ text, scheme: metaText(map.scheme) });
    } else if (node.t === 'MetaList' && Array.isArray(node.c)) node.c.forEach(visit);
    else {
      const text = metaText(node);
      if (text) result.push({ text, scheme: '' });
    }
  };
  visit(value);
  return result;
}

/** Read the values that the build needs from Pandoc JSON output for the metadata file. */
export function parseMetadata(json: string): BookMetadata {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new Error('Pandoc вернул некорректный ответ при чтении метаданных.');
  }
  const meta = isMeta(data) && isMeta((data as { meta?: unknown }).meta) ? (data as { meta: Record<string, unknown> }).meta : {};
  let title = metaText(meta.title);
  // EPUB title lists use objects with `type: main`.
  if (isMeta(meta.title) && meta.title.t === 'MetaList' && Array.isArray(meta.title.c)) {
    const main = meta.title.c.map(mapOf).find((item) => item && metaText(item.type).toLowerCase().includes('main'));
    if (main) title = metaText(main.text);
  }
  const ibooks = mapOf(meta.ibooks);
  return {
    title,
    version: metaText(meta.version),
    ibooksVersion: ibooks && 'version' in ibooks ? metaText(ibooks.version) : undefined,
    date: metaText(meta.date),
    lang: metaText(meta.lang ?? meta.language),
    identifiers: identifiers(meta.identifier),
    empty: emptyFields(meta),
    raw: meta
  };
}

export type MetadataChanges = { version?: string | undefined; date?: string | undefined };

// A block scalar value (`|` or `>-`) continues on the next lines with a larger indent.
const blockScalar = /^[|>][-+0-9]*(?:[ \t]+#.*)?$/;
// Values that the line update cannot replace safely: block scalars, anchors, aliases, tags, and flow collections.
const unsupportedValue = /^[|>&*!{[]/;

/**
 * Split a mapping line at the first colon that a space, a tab, or the line end follows.
 * A plain string scan keeps the time linear for any line.
 */
function keyValue(line: string): { key: string; value: string } | undefined {
  const body = line.trimStart();
  for (let index = body.indexOf(':'); index > 0; index = body.indexOf(':', index + 1)) {
    const next = body[index + 1];
    if (next === undefined || next === ' ' || next === '\t') return { key: body.slice(0, index).trimEnd(), value: body.slice(index + 1).trim() };
  }
  return undefined;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function replaceValue(field: string, value: string, indent: number, change: string): string {
  if (unsupportedValue.test(value.trim())) throw new Error(`Поле ${field} в metadata.yaml имеет неподдерживаемую форму YAML. Запишите его значение в одну строку, например "".`);
  const key = field.slice(field.lastIndexOf('.') + 1);
  return `${' '.repeat(indent)}${key}: ${quote(change)}`;
}

/**
 * Replace the top-level version and date lines, and the direct ibooks.version line, in the YAML text.
 * Lines in block scalars, deeper keys, and other sections do not change. Comments stay, except a comment
 * on a replaced line. Throw when a required line is missing or repeated, or has an unsupported form.
 * The caller compares the Pandoc metadata before and after the change, because a line scan cannot
 * see all YAML forms.
 */
export function updateMetadataText(source: string, changes: MetadataChanges): string {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const found = { version: 0, date: 0, ibooks: 0, ibooksVersion: 0 };
  let inIbooks = false;
  let childIndent: number | undefined;
  let scalarIndent: number | undefined;
  const out = source.split(/\r?\n/).map((line) => {
    const blank = line.trim() === '';
    const indent = indentOf(line);
    if (scalarIndent !== undefined) {
      if (blank || indent > scalarIndent) return line;
      scalarIndent = undefined;
    }
    if (blank || line.trimStart().startsWith('#')) return line;
    const pair = keyValue(line);
    const value = pair?.value ?? '';
    const opensScalar = blockScalar.test(value);
    if (indent === 0) {
      inIbooks = false;
      childIndent = undefined;
      if (opensScalar) scalarIndent = 0;
      const key = pair?.key;
      if (key === 'version' || key === 'date') {
        found[key] += 1;
        const change = changes[key];
        if (change !== undefined) return replaceValue(key, value, 0, change);
      } else if (key === 'ibooks') {
        found.ibooks += 1;
        // Only the block form `ibooks:` with nested lines is updated. The mismatch check reports other forms.
        inIbooks = value === '' || value.startsWith('#');
      }
      return line;
    }
    if (inIbooks) {
      childIndent ??= indent;
      if (indent === childIndent && pair?.key === 'version') {
        found.ibooksVersion += 1;
        if (changes.version !== undefined) return replaceValue('ibooks.version', value, indent, changes.version);
      }
    }
    if (opensScalar) scalarIndent = indent;
    return line;
  });
  if (found.version > 1 || found.date > 1 || found.ibooks > 1 || found.ibooksVersion > 1) throw new Error('В metadata.yaml поле version, date, ibooks или ibooks.version записано несколько раз.');
  if (changes.version !== undefined && !found.version) throw new Error('В metadata.yaml нет строки version: на верхнем уровне. Добавьте version: "".');
  if (changes.date !== undefined && !found.date) throw new Error('В metadata.yaml нет строки date: на верхнем уровне. Добавьте date: "".');
  return out.join(newline);
}

/** Build settings that a user can set once in `metadata.yaml` instead of answering the matching `tx-rebook build` question. */
export type RebookConfig = {
  input?: string;
  output?: string;
  cover?: string;
  css?: string;
  cssEpub?: string;
  cssHtml?: string;
  cssFb2?: string;
  cssMode?: string;
  referenceDoc?: string;
  formats?: string;
  mode?: string;
  bump?: string;
  bookDate?: string;
  typografRules?: string;
  typografProfile?: string;
};

// The YAML key for each setting, in the same words as the matching command-line parameter.
const rebookConfigKeys: Record<string, keyof RebookConfig> = {
  input: 'input',
  output: 'output',
  cover: 'cover',
  css: 'css',
  'css-epub': 'cssEpub',
  'css-html': 'cssHtml',
  'css-fb2': 'cssFb2',
  'css-mode': 'cssMode',
  'reference-doc': 'referenceDoc',
  formats: 'formats',
  mode: 'mode',
  bump: 'bump',
  'book-date': 'bookDate',
  'typograf-rules': 'typografRules',
  'typograf-profile': 'typografProfile'
};

/**
 * Decode one scalar value of the `rebook` block: a double- or single-quoted string, or a plain word.
 * An empty value, `~`, or `null` means the setting is not set. A block scalar, anchor, alias, tag, or
 * flow collection is not a plain value that this reader can decode, so it stops with a clear error.
 */
function decodeConfigValue(field: string, raw: string): string | undefined {
  const value = raw.trim();
  if (value === '' || value === '~' || value.toLowerCase() === 'null') return undefined;
  if (unsupportedValue.test(value)) throw new Error(`Поле rebook.${field} в metadata.yaml имеет неподдерживаемую форму YAML. Запишите его значение в одну строку, например "".`);
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0] as '"' | "'";
    const end = value.lastIndexOf(quote);
    if (end <= 0) throw new Error(`Поле rebook.${field} в metadata.yaml имеет незакрытую кавычку.`);
    const body = value.slice(0, end + 1);
    if (quote === '"') {
      try {
        return (JSON.parse(body) as string) || undefined;
      } catch {
        throw new Error(`Поле rebook.${field} в metadata.yaml содержит некорректную строку в кавычках.`);
      }
    }
    return body.slice(1, -1).replace(/''/g, "'") || undefined;
  }
  // A plain scalar may have a trailing comment after at least one space.
  const commentAt = value.search(/\s#/);
  return (commentAt === -1 ? value : value.slice(0, commentAt)).trim() || undefined;
}

/**
 * Read the optional top-level `rebook` map from `metadata.yaml` text: build settings that a plain line
 * scan can read safely. Only direct, single-line scalar values are supported, the same values that a
 * command-line parameter accepts. An unknown field name, a repeated field or block, or a nested value
 * stops the read with a clear error, instead of silently ignoring a setting the user wrote.
 */
export function parseRebookConfig(source: string): RebookConfig {
  const config: RebookConfig = {};
  const seen = new Set<keyof RebookConfig>();
  let found = 0;
  let inBlock = false;
  let childIndent: number | undefined;
  let scalarIndent: number | undefined;
  for (const line of source.split(/\r?\n/)) {
    const blank = line.trim() === '';
    const indent = indentOf(line);
    if (scalarIndent !== undefined) {
      if (blank || indent > scalarIndent) continue;
      scalarIndent = undefined;
    }
    if (blank || line.trimStart().startsWith('#')) continue;
    const pair = keyValue(line);
    const value = pair?.value ?? '';
    const opensScalar = blockScalar.test(value);
    if (indent === 0) {
      inBlock = false;
      childIndent = undefined;
      if (opensScalar) scalarIndent = 0;
      if (pair?.key === 'rebook') {
        found += 1;
        if (value !== '') throw new Error('Поле rebook в metadata.yaml должно быть отображением без значения в той же строке, например "rebook:".');
        inBlock = true;
      }
      continue;
    }
    if (inBlock) {
      childIndent ??= indent;
      if (!pair || indent !== childIndent) throw new Error(`Поле rebook в metadata.yaml должно содержать только простые значения на один уровень вложенности: ${line.trim()}`);
      const field = rebookConfigKeys[pair.key];
      if (!field) throw new Error(`Неизвестное поле rebook.${pair.key} в metadata.yaml.`);
      if (seen.has(field)) throw new Error(`Поле rebook.${pair.key} в metadata.yaml указано повторно.`);
      seen.add(field);
      const decoded = decodeConfigValue(pair.key, pair.value);
      if (decoded !== undefined) config[field] = decoded;
    }
    if (opensScalar) scalarIndent = indent;
  }
  if (found > 1) throw new Error('В metadata.yaml поле rebook указано несколько раз.');
  return config;
}

/**
 * Top-level metadata fields that differ between two Pandoc metadata maps. The fields that the update
 * changes on purpose (version, date, and ibooks.version) are not compared.
 */
export function changedFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const strip = (meta: Record<string, unknown>): Record<string, unknown> => {
    const copy = { ...meta };
    delete copy.version;
    delete copy.date;
    const ibooks = mapOf(copy.ibooks);
    if (ibooks) {
      const inner = { ...ibooks };
      delete inner.version;
      copy.ibooks = { t: 'MetaMap', c: inner };
    }
    return copy;
  };
  const left = strip(before);
  const right = strip(after);
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((key) => JSON.stringify(left[key]) !== JSON.stringify(right[key])).sort();
}

/** Read a metadata file for an update. Refuse links, because a rename would replace the link, not its target. */
function readForUpdate(path: string): { text: string; mode: number } {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Метаданные должны быть обычным файлом: ${path}`);
    if (stat.nlink !== 1) throw new Error(`У файла метаданных есть жёсткие ссылки: ${path}. Обновление отменено.`);
    if (stat.size > metadataLimit) throw new Error(`Файл метаданных больше 1 МБ: ${path}`);
    return { text: readFileSync(fd, 'utf8'), mode: stat.mode & 0o777 };
  } finally {
    closeSync(fd);
  }
}

/**
 * Check that the update can replace the file: a regular file, not a link, without other hard links,
 * and with the text that the build read. The build runs this check before it makes results.
 */
export function checkMetadataUpdate(path: string, expected: string): { text: string; mode: number } {
  if (lstatSync(path).isSymbolicLink()) throw new Error(`Файл метаданных — символическая ссылка: ${path}. Обновите версию и дату в исходном файле вручную.`);
  const current = readForUpdate(path);
  if (current.text !== expected) throw new Error(`Файл метаданных изменился во время работы: ${path}. Запустите программу снова.`);
  return current;
}

export type PreparedUpdate = { path: string; expected: string; temporary: string };

/** Write the new metadata text into a temporary file next to the original. The original does not change. */
export function prepareMetadataUpdate(path: string, expected: string, changes: MetadataChanges): PreparedUpdate {
  const current = checkMetadataUpdate(path, expected);
  const next = updateMetadataText(current.text, changes);
  const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  writeFileSync(temporary, next, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try {
    chmodSync(temporary, current.mode);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return { path, expected, temporary };
}

/** Replace the original atomically after a check that nobody changed it during the run. */
export function commitMetadataUpdate(update: PreparedUpdate): void {
  checkMetadataUpdate(update.path, update.expected);
  renameSync(update.temporary, update.path);
}

export function discardMetadataUpdate(update: PreparedUpdate): void {
  rmSync(update.temporary, { force: true });
}

/** Write new version or date values atomically. */
export function updateMetadataFile(path: string, expected: string, changes: MetadataChanges): void {
  const update = prepareMetadataUpdate(path, expected, changes);
  try {
    commitMetadataUpdate(update);
  } finally {
    discardMetadataUpdate(update);
  }
}

/** Read the metadata text for a later update check. The checks and the read use one file descriptor. */
export function readMetadataText(path: string): string {
  // O_NONBLOCK keeps a FIFO at the path from blocking the open. fstat then rejects it.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Метаданные должны быть обычным файлом: ${path}`);
    if (stat.size > metadataLimit) throw new Error(`Файл метаданных больше 1 МБ: ${path}`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

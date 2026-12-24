import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { graphemes } from '@reBook/metadata';
import { hasAccessControlList } from '@reBook/tools';
import { isFormattedManuscriptName } from '@reBook/typograf';

export type Kind = 'epub' | 'docx' | 'html' | 'fb2' | 'pdf' | 'other';
export type Target = { key: string; label: string; writer: string; extension: string; kind: Kind };
export type Mode = 'beta' | 'production';

export const profiles: readonly Target[] = [
  { key: 'epub', label: 'EPUB', writer: 'epub3', extension: 'epub', kind: 'epub' },
  { key: 'docx', label: 'DOCX', writer: 'docx', extension: 'docx', kind: 'docx' },
  { key: 'html', label: 'HTML', writer: 'html5', extension: 'html', kind: 'html' },
  { key: 'fb2', label: 'FB2', writer: 'fb2', extension: 'fb2', kind: 'fb2' },
  // Pandoc writes Typst markup, and the typst program makes the PDF from it.
  { key: 'pdf', label: 'PDF', writer: 'typst', extension: 'pdf', kind: 'pdf' }
];
const aliases: Record<string, string> = { word: 'docx' };
const writerPattern = /^[a-z0-9][a-z0-9+.-]{0,31}$/;

/** A --reference-doc value that selects the built-in DOCX template on purpose. */
export const builtinReferenceDoc = 'builtin';

export const limits = { input: 64 * 1024 * 1024, cover: 32 * 1024 * 1024, css: 1024 * 1024, referenceDoc: 32 * 1024 * 1024 };

/** File extension for a Pandoc writer that has no profile. */
export function writerExtension(writer: string): string | undefined {
  if (writer === 'epub2' || writer === 'epub3' || writer === 'epub') return 'epub';
  if (writer === 'html4' || writer === 'html5' || writer === 'html') return 'html';
  return /^[a-z0-9]{1,16}$/.test(writer) ? writer : undefined;
}

/**
 * Resolve a comma-separated format list. Profiles get tuned Pandoc options. Other Pandoc
 * writers are accepted only when the installed Pandoc lists them.
 */
export function resolveFormats(raw: string, writers: readonly string[]): Target[] {
  const available = new Set(writers);
  const targets: Target[] = [];
  const unknown: string[] = [];
  for (const token of raw.split(',')) {
    const name = token.trim().toLowerCase();
    if (!name) continue;
    const normalized = aliases[name] ?? name;
    // The PDF profile is found only by its key: the name typst selects the Pandoc writer that makes Typst markup.
    const profile = profiles.find((item) => item.key === normalized || (item.kind !== 'pdf' && item.writer === normalized));
    if (profile) {
      if (!available.has(profile.writer)) unknown.push(name);
      else if (!targets.some((item) => item.key === profile.key)) targets.push(profile);
      continue;
    }
    const extension = writerPattern.test(normalized) ? writerExtension(normalized) : undefined;
    if (!extension || !available.has(normalized)) {
      unknown.push(name);
      continue;
    }
    if (!targets.some((item) => item.key === normalized)) targets.push({ key: normalized, label: normalized, writer: normalized, extension, kind: 'other' });
  }
  if (unknown.length) throw new Error(`Неизвестный формат: ${unknown.join(', ')}. Доступно: epub, docx, html, fb2, pdf и другие форматы Pandoc.`);
  if (!targets.length) throw new Error('Не выбран ни один формат.');
  const extensions = targets.map((item) => item.extension);
  if (new Set(extensions).size !== extensions.length) throw new Error('Два формата дают файлы с одинаковым расширением. Выберите один из них.');
  return targets;
}

export function parseMode(value: string): Mode {
  const mode = value.trim().toLowerCase();
  if (mode === 'beta') return 'beta';
  if (mode === 'production' || mode === 'prod') return 'production';
  throw new Error('--mode: укажите beta или production.');
}

/** How a user's own CSS combines with the built-in stylesheet for EPUB and HTML. */
export type CssMode = 'extend' | 'override';

export function parseCssMode(value: string): CssMode {
  const mode = value.trim().toLowerCase();
  if (mode === 'extend') return 'extend';
  if (mode === 'override') return 'override';
  throw new Error('--css-mode: укажите extend или override.');
}

/** File name stem: title, beta mark, and version. Characters that file systems reject become `_`. */
export function outputStem(title: string, version: string, mode: Mode): string {
  let safe = title
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}/\\:*?"<>|]/gu, '_')
    .replace(/\s+/g, ' ')
    .trim();
  // Remove leading and trailing dots and spaces without a backtracking regular expression.
  let start = 0;
  let end = safe.length;
  while (start < end && (safe[start] === '.' || safe[start] === ' ')) start++;
  while (end > start && (safe[end - 1] === '.' || safe[end - 1] === ' ')) end--;
  safe = graphemes(safe.slice(start, end)).slice(0, 120).join('').trim();
  if (!safe) safe = 'book';
  const parts = [safe];
  if (mode === 'beta') parts.push('beta');
  if (version) parts.push(version.replace(/[.+]/g, '_'));
  return parts.join(' - ');
}

/** Directory with the default Lua filter, CSS, and reference.docx. It works from dist/src and from src. */
export function assetDirectory(moduleUrl: string = import.meta.url): string {
  const here = dirname(fileURLToPath(moduleUrl));
  for (const candidate of [join(here, '..', '..', 'assets'), join(here, '..', 'assets')]) {
    try {
      if (statSync(join(candidate, 'scene-breaks.lua')).isFile()) return realpathSync(candidate);
    } catch {
      /* Try the next location. */
    }
  }
  throw new Error('Не найдены встроенные файлы оформления (assets). Переустановите пакет.');
}

function head(path: string, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  const fd = openSync(path, 'r');
  try {
    const read = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

export type FileKind = 'input' | 'cover' | 'css' | 'referenceDoc';
const fileLabels: Record<FileKind, string> = { input: 'Исходный файл', cover: 'Обложка', css: 'Файл CSS', referenceDoc: 'Шаблон DOCX' };
const coverExtensions = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

/** Image formats that EPUB 3 readers support, by file signature. */
export function isCoverImage(bytes: Buffer): boolean {
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return true;
  const ascii = bytes.toString('latin1');
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return true;
  return ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP';
}

/** Check a file that Pandoc reads. Return its real path. A link is accepted, because the file is only read. */
export function checkFile(path: string, kind: FileKind): string {
  const label = fileLabels[kind];
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new Error(`${label} не найден: ${path}`);
  }
  const stat = statSync(real);
  if (!stat.isFile()) throw new Error(`${label} должен быть обычным файлом: ${path}`);
  if (stat.size > limits[kind]) throw new Error(`${label} больше ${String(Math.round(limits[kind] / 1024 / 1024))} МБ: ${path}`);
  if (stat.size === 0) throw new Error(`${label} пустой: ${path}`);
  const extension = extname(real).toLowerCase();
  if (kind === 'cover' && (!coverExtensions.has(extension) || !isCoverImage(head(real, 16)))) throw new Error(`${label}: нужен файл JPEG, PNG, GIF или WebP: ${path}`);
  if (kind === 'referenceDoc' && (extension !== '.docx' || !head(real, 4).equals(Buffer.from('PK\x03\x04', 'latin1')))) throw new Error(`${label}: нужен файл .docx: ${path}`);
  if (kind === 'css' && (extension !== '.css' || head(real, 4096).includes(0))) throw new Error(`${label}: нужен текстовый файл .css: ${path}`);
  if (kind === 'input' && head(real, 4096).includes(0)) throw new Error(`${label}: нужен текстовый файл Markdown: ${path}`);
  if (kind === 'input' && isFormattedManuscriptName(basename(real))) throw new Error(`${label}: файл *.formatted.md создаётся типографированием автоматически, укажите исходный манускрипт: ${path}`);
  return real;
}

export type PandocContext = {
  dataDir: string;
  metadata: string;
  filter: string;
  /** CSS files for EPUB, in link order: an earlier file's rules give way to a later file's rule of the same specificity. */
  cssEpub: string[];
  /** CSS files for HTML, in the same link-order rule as cssEpub. Set independently of it. */
  cssHtml: string[];
  referenceDoc: string;
  /** Page settings for PDF. The book metadata comes later on the command line, so its values win. */
  pdfDefaults: string;
  /** Typst functions for the PDF layout. Pandoc puts them before the body, and the Lua filter calls them. */
  pdfStyles: string;
  cover: string | undefined;
  mode: Mode;
  resourcePath: string;
  input: string;
};

/**
 * Pandoc arguments for one format. Options use the `--name=value` form, and the input follows `--`,
 * so a path never becomes an option. The private data directory keeps user templates, defaults,
 * and init.lua out of the build.
 */
export function pandocArguments(target: Target, context: PandocContext, output: string): string[] {
  const metadata = target.kind === 'pdf' ? [`--metadata-file=${context.pdfDefaults}`, `--metadata-file=${context.metadata}`] : [`--metadata-file=${context.metadata}`];
  const args = [`--data-dir=${context.dataDir}`, ...metadata, `--resource-path=${context.resourcePath}`, `--lua-filter=${context.filter}`];
  if (target.kind === 'epub') {
    args.push('--to=epub3', '--split-level=1', ...context.cssEpub.map((path) => `--css=${path}`));
    if (context.cover) args.push(`--epub-cover-image=${context.cover}`);
    if (context.mode === 'beta') args.push('--epub-title-page=false');
  } else if (target.kind === 'docx') {
    args.push('--to=docx', `--reference-doc=${context.referenceDoc}`);
  } else if (target.kind === 'html') {
    args.push('--to=html5', '--standalone', '--embed-resources', ...context.cssHtml.map((path) => `--css=${path}`));
  } else if (target.kind === 'fb2') {
    args.push('--to=fb2');
    // FB2 has no option for the cover. The writer reads the cover-image field. The value stays a string.
    if (context.cover) args.push(`--metadata=cover-image:${context.cover}`);
  } else if (target.kind === 'pdf') {
    // The output is Typst markup for typst. Pandoc runs in the PDF directory, so the copies of images go to
    // media/ in it, and the image paths in the markup are relative to that directory.
    args.push('--to=typst', '--standalone', '--extract-media=media', `--include-in-header=${context.pdfStyles}`);
  } else {
    args.push(`--to=${target.writer}`);
  }
  args.push(`--output=${output}`, '--', context.input);
  return args;
}

/**
 * Arguments for typst. The root is the private PDF directory, so the markup can read only the Pandoc
 * output and the image copies in it. The package directories are empty private directories, so typst
 * does not read the local packages of the user and does not write into the user package cache.
 */
export function typstArguments(root: string, packages: string, input: string, output: string): string[] {
  return ['compile', `--root=${root}`, `--package-path=${join(packages, 'local')}`, `--package-cache-path=${join(packages, 'cache')}`, '--', input, output];
}

/**
 * Embed the CSS chain into an FB2 file that Pandoc wrote. The Pandoc FB2 writer has no option for CSS.
 * FB2 keeps styles in stylesheet elements at the start of FictionBook. One element holds the files in
 * link order, so a later file wins a cascade tie as in EPUB and HTML. The text is escaped for XML.
 */
export function embedFb2Stylesheet(path: string, cssFiles: readonly string[]): void {
  if (cssFiles.length === 0) return;
  const css = cssFiles
    .map((file) => {
      const text = readFileSync(file, 'utf8');
      if (Buffer.byteLength(text) > limits.css) throw new Error(`Файл CSS больше ${String(Math.round(limits.css / 1024 / 1024))} МБ: ${file}`);
      return text;
    })
    .join('\n')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
  const xml = readFileSync(path, 'utf8');
  const root = /<FictionBook(?:\s[^>]*)?>/.exec(xml);
  if (!root) throw new Error('В FB2 от Pandoc нет корневого элемента FictionBook.');
  const end = root.index + root[0].length;
  writeFileSync(path, `${xml.slice(0, end)}<stylesheet type="text/css">${css}</stylesheet>${xml.slice(end)}`, 'utf8');
}

/** Text of the beta notice at the start of the book. The language follows the book. */
export function betaNotice(title: string, version: string, date: string, lang: string): string {
  const russian = /^ru\b/i.test(lang);
  const escaped = title.replace(/[\\`*_{}[\]()#+\-.!<>|~^$@"']/g, '\\$&');
  return [
    '::: {.beta-notice}',
    `**${escaped}**`,
    '',
    version ? `Beta ${version}` : 'Beta',
    '',
    date,
    '',
    russian ? 'Черновая версия для бета-чтения.' : 'Draft version for beta readers.',
    russian ? 'Пожалуйста, не распространять.' : 'Please do not distribute.',
    ':::',
    '',
    ''
  ].join('\n');
}

/** Write the beta input into the private work directory. The source file does not change. */
export function writeBetaInput(source: string, notice: string, workDir: string): string {
  const path = join(workDir, 'beta-input.md');
  writeFileSync(path, `${notice}${readFileSync(source, 'utf8')}`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  return path;
}

function lstatOrUndefined(path: string): ReturnType<typeof lstatSync> | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Check the output directory. Return true when it exists. A link or a file at the path stops the build. */
export function checkOutputDirectory(path: string): boolean {
  const stat = lstatOrUndefined(path);
  if (!stat) return false;
  if (stat.isSymbolicLink()) throw new Error(`Выходной каталог не должен быть символической ссылкой: ${path}`);
  if (!stat.isDirectory()) throw new Error(`Выходной путь не является каталогом: ${path}`);
  return true;
}

export function createOutputDirectory(path: string): void {
  if (checkOutputDirectory(path)) return;
  mkdirSync(path, { recursive: true, mode: 0o755 });
  checkOutputDirectory(path);
}

/** State of a result path: free, an existing regular file, or something that must not be replaced. */
export function targetState(path: string): 'free' | 'file' {
  const stat = lstatOrUndefined(path);
  if (!stat) return 'free';
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`По пути результата лежит не обычный файл: ${path}. Удалите его или выберите другой каталог.`);
  return 'file';
}

/** A finished file and its result path. `replace` allows the replacement of an existing file at that path. */
/**
 * A finished file and its target path. `replace` allows the replacement of an existing file at that
 * path. `mode` limits the permission bits: a new file gets exactly `mode`, and a replaced file keeps
 * only the bits that both the old file and `mode` allow. Without `mode`, a new file gets 0644 minus
 * the umask, and a replaced file keeps its bits.
 */
export type Placement = { source: string; target: string; replace: boolean; mode?: number | undefined };

type Identity = { dev: number; ino: number };
type Staged = { target: string; temporary: string; placed?: Identity | undefined; backup?: string; replaced?: boolean; created?: boolean };

function identity(path: string): Identity | undefined {
  try {
    const stat = lstatSync(path);
    return { dev: stat.dev, ino: stat.ino };
  } catch {
    return undefined;
  }
}

function isPlaced(path: string, placed: Identity | undefined): boolean {
  const current = identity(path);
  return placed !== undefined && current !== undefined && current.dev === placed.dev && current.ino === placed.ino;
}

function removeQuietly(path: string): boolean {
  try {
    rmSync(path, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Undo the placed files in reverse order. A path changes back only while it still holds the file of
 * this build: a newer file from another process stays, and the old file stays in its copy.
 * Return the result paths that did not come back.
 */
function rollback(staged: readonly Staged[]): string[] {
  const failed: string[] = [];
  for (const entry of [...staged].reverse()) {
    try {
      if (entry.replaced && entry.backup) {
        if (!isPlaced(entry.target, entry.placed)) {
          failed.push(`${entry.target}: файл изменён другим процессом, прежний файл сохранён как ${entry.backup}`);
          continue;
        }
        renameSync(entry.backup, entry.target);
      } else if (entry.created && isPlaced(entry.target, entry.placed)) rmSync(entry.target);
      if (entry.backup) rmSync(entry.backup, { force: true });
    } catch {
      failed.push(entry.backup ? `${entry.target} (копия: ${entry.backup})` : entry.target);
    }
  }
  return failed;
}

/** Check that a result path may be replaced: a regular file without an ACL, which the new file would not keep. */
function checkReplaceable(target: string): number {
  const stat = lstatSync(target);
  if (!stat.isFile()) throw new Error(`По пути результата лежит не обычный файл: ${target}. Удалите его или выберите другой каталог.`);
  if (hasAccessControlList(target)) throw new Error(`У файла результата есть ACL: ${target}. Новый файл не получит эти ограничения доступа. Удалите файл или выберите другой каталог.`);
  return stat.mode & 0o777;
}

function limitMode(existing: number, limit: number | undefined): number {
  return limit === undefined ? existing : existing & limit;
}

/** Check the result paths before the build: each path is free, or may be replaced and has no ACL. */
export function checkTargets(items: readonly { target: string; replace: boolean }[]): void {
  for (const item of items) {
    if (targetState(item.target) !== 'file') continue;
    if (!item.replace) throw new Error(`Файл уже существует: ${item.target}. Используйте --overwrite.`);
    checkReplaceable(item.target);
  }
}

/**
 * Put finished files into the output directory as one step. Each file goes into a temporary copy in
 * the target directory first. Only a placement with `replace` can replace an existing file, and only a
 * regular file without an ACL. The new file gets the permission bits of the old file. A hard link
 * keeps each replaced file until the end. A free name gets the file through a hard link, which never
 * replaces an entry. `finish` runs when all files are in place. When a step or `finish` fails, the old
 * files come back and the new names are removed. Return the copies of old files that stayed on disk.
 */
export function placeFiles(items: readonly Placement[], finish: () => void = () => undefined): string[] {
  const staged: Staged[] = [];
  const sibling = (target: string, suffix: string): string => join(dirname(target), `.${basename(target)}.${randomUUID()}.${suffix}`);
  try {
    for (const item of items) {
      const existing = targetState(item.target) === 'file';
      if (existing && !item.replace) throw new Error(`Файл уже существует: ${item.target}. Используйте --overwrite.`);
      const temporary = sibling(item.target, 'tmp');
      // A copy for a replaced file starts private and then gets the permission bits of that file.
      // A copy that gets limited bits starts private, so it is never readable by others before chmod.
      writeFileSync(temporary, readFileSync(item.source), { flag: 'wx', mode: existing || item.mode !== undefined ? 0o600 : 0o644 });
      const entry: Staged = { target: item.target, temporary };
      staged.push(entry);
      if (existing) chmodSync(temporary, limitMode(checkReplaceable(item.target), item.mode));
      else if (item.mode !== undefined) chmodSync(temporary, item.mode);
      entry.placed = identity(temporary);
    }
    for (const [index, entry] of staged.entries()) {
      const existing = targetState(entry.target) === 'file';
      if (existing && items[index]?.replace) {
        chmodSync(entry.temporary, limitMode(checkReplaceable(entry.target), items[index]?.mode));
        entry.backup = sibling(entry.target, 'old');
        linkSync(entry.target, entry.backup);
        renameSync(entry.temporary, entry.target);
        entry.replaced = true;
      } else {
        try {
          linkSync(entry.temporary, entry.target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Файл появился во время сборки: ${entry.target}. Запустите сборку снова.`, { cause: error });
          throw error;
        }
        entry.created = true;
      }
    }
    finish();
  } catch (error) {
    const touched = staged.some((entry) => entry.replaced || entry.created);
    const failed = rollback(staged);
    const message = error instanceof Error ? error.message : String(error);
    if (failed.length) throw new Error(`${message}\nНе удалось вернуть прежнее состояние файлов результата:\n${failed.join('\n')}`, { cause: error });
    if (touched) throw new Error(`${message}\nПрежние файлы результата восстановлены.`, { cause: error });
    throw error;
  } finally {
    for (const entry of staged) removeQuietly(entry.temporary);
  }
  return staged.flatMap((entry) => (entry.backup && !removeQuietly(entry.backup) ? [entry.backup] : []));
}

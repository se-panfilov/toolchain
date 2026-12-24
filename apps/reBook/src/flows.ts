import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import {
  assetDirectory,
  betaNotice,
  builtinReferenceDoc,
  checkFile,
  checkOutputDirectory,
  checkTargets,
  createOutputDirectory,
  embedFb2Stylesheet,
  type FileKind,
  limits,
  type Mode,
  outputStem,
  pandocArguments,
  type PandocContext,
  parseCssMode,
  parseMode,
  placeFiles,
  type Placement,
  profiles,
  resolveFormats,
  type Target,
  targetState,
  typstArguments,
  writeBetaInput
} from '@reBook/book';
import {
  autoDate,
  type BookMetadata,
  type Bump,
  bumpVersion,
  changedFields,
  checkMetadataUpdate,
  commitMetadataUpdate,
  defaultLanguage,
  defaultRights,
  discardMetadataUpdate,
  fieldProblem,
  isIsoDate,
  isSemver,
  localDate,
  type MetadataChanges,
  type MetadataFields,
  newIdentifier,
  parseBump,
  parseMetadata,
  parseRebookConfig,
  type PreparedUpdate,
  prepareMetadataUpdate,
  readMetadataText,
  type RebookConfig,
  renderMetadata,
  updateMetadataText,
  writeNewFile
} from '@reBook/metadata';
import type { Asker, TerminalStyle } from '@reBook/prompts';
import { findEpubcheck, findPandoc, findTypst, lastLines, minimumPandocForPdf, type Pandoc, run, runChecked, supportsPdf } from '@reBook/tools';
import {
  buildWhitelist,
  checkWhitelistName,
  defaultWhitelistPath,
  formattedManuscriptPath,
  isFormattedManuscriptName,
  loadWhitelistFile,
  parseTypografProfile,
  profileLabels,
  renderWhitelist,
  typografExecute,
  type TypografProfileName,
  type TypografWhitelist
} from '@reBook/typograf';

export type Say = (text: string, tone?: keyof TerminalStyle) => void;
/** Result lines for stdout. In the mode without questions, stdout has only result paths. */
export type Emit = (line: string) => void;

export type InitOptions = {
  metadata: string | undefined;
  title: string | undefined;
  author: string | undefined;
  lang: string | undefined;
  description: string | undefined;
  rights: string | undefined;
  yes: boolean;
  dryRun: boolean;
};

export type BuildOptions = {
  input: string | undefined;
  metadata: string | undefined;
  output: string | undefined;
  cover: string | undefined;
  referenceDoc: string | undefined;
  css: string | undefined;
  cssEpub: string | undefined;
  cssHtml: string | undefined;
  cssFb2: string | undefined;
  cssMode: string | undefined;
  formats: string | undefined;
  mode: string | undefined;
  bookVersion: string | undefined;
  bump: Bump | undefined;
  bookDate: string | undefined;
  typografRules: string | undefined;
  typografProfile: string | undefined;
  overwrite: boolean;
  yes: boolean;
  dryRun: boolean;
};

export const defaultMetadata = 'metadata.yaml';
export const defaultOutput = 'build';
const typstInstall = 'brew install typst';

/** Ask until the check accepts the answer. The rejected answer stays in the field for editing. */
async function askValid(ask: Asker, question: string, initial: string, check: (value: string) => string | undefined, say: Say): Promise<string> {
  let value = initial;
  for (;;) {
    value = await ask.text(question, value);
    const problem = check(value);
    if (!problem) return value;
    say(problem, 'warning');
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fileCheck(kind: FileKind, optional: boolean): (value: string) => string | undefined {
  return (value) => {
    if (optional && value === '') return undefined;
    if (value === '') return 'Укажите путь.';
    try {
      checkFile(resolve(value), kind);
      return undefined;
    } catch (error) {
      return errorText(error);
    }
  };
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const initQuestions: { name: keyof MetadataFields; question: string }[] = [
  { name: 'title', question: 'Название книги' },
  { name: 'author', question: 'Автор' },
  { name: 'lang', question: 'Язык (код BCP 47)' },
  { name: 'description', question: 'Описание (можно оставить пустым)' },
  { name: 'rights', question: 'Права' }
];

/** Create metadata.yaml. Return its path, or undefined when the user cancels or for a dry-run. */
export async function runInit(options: InitOptions, ask: Asker | undefined, say: Say, emit: Emit, cwd = process.cwd()): Promise<string | undefined> {
  const target = resolve(cwd, options.metadata ?? defaultMetadata);
  if (exists(target)) throw new Error(`Файл уже существует: ${target}. Существующий файл не перезаписывается.`);
  const defaults: MetadataFields = { title: '', author: '', lang: defaultLanguage, description: '', rights: defaultRights };
  const fields: MetadataFields = { ...defaults };
  for (const { name, question } of initQuestions) {
    const given = options[name];
    if (given !== undefined) {
      const value = given.trim();
      const problem = fieldProblem(name, value);
      if (problem) throw new Error(problem);
      fields[name] = value;
    } else if (ask) {
      fields[name] = await askValid(ask, question, defaults[name], (value) => fieldProblem(name, value), say);
    } else {
      const problem = fieldProblem(name, defaults[name]);
      if (problem) throw new Error(`${problem} Укажите --${name}.`);
    }
  }
  const identifier = newIdentifier();
  const text = renderMetadata(fields, identifier);
  say(`Файл: ${target}`, 'strong');
  say(`  Название:   ${fields.title}`);
  say(`  Автор:      ${fields.author}`);
  say(`  Язык:       ${fields.lang}`);
  say(`  Identifier: ${identifier}`, 'muted');
  if (options.dryRun) {
    say('Dry-run: файл не создан. Содержимое:', 'success');
    say(text);
    return undefined;
  }
  if (ask && !(await ask.confirm('Создать файл?', true))) {
    say('Отменено.');
    return undefined;
  }
  writeNewFile(target, text);
  say('✓ metadata.yaml создан. Дата и версия запрашиваются при сборке.', 'success');
  if (!ask) emit(target);
  return target;
}

/** A single Markdown file in the directory is a useful default. A generated `*.formatted.md` does not count. */
export function defaultInput(cwd: string): string {
  try {
    const files = readdirSync(cwd, { withFileTypes: true }).filter(
      (entry) => entry.isFile() && /\.(md|markdown)$/i.test(entry.name) && !/^readme\./i.test(entry.name) && !isFormattedManuscriptName(entry.name)
    );
    return files.length === 1 && files[0] ? files[0].name : '';
  } catch {
    return '';
  }
}

export function defaultCover(cwd: string): string {
  return ['cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp'].find((name) => exists(join(cwd, name))) ?? '';
}

/**
 * Show a command for the user in POSIX shell quoting. Single quotes stop all expansions, so a title
 * with `$(…)` or backticks stays text when the user copies the command into a shell.
 */
export function printable(tool: string, args: readonly string[]): string {
  return [tool, ...args].map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`)).join(' ');
}

/** Read the manuscript through one file descriptor. */
function readSource(path: string): { text: string } {
  // O_NONBLOCK keeps a FIFO at the path from blocking the open. fstat then rejects it.
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`Исходный файл должен быть обычным файлом: ${path}`);
    if (stat.size > limits.input) throw new Error(`Исходный файл больше ${String(Math.round(limits.input / 1024 / 1024))} МБ: ${path}`);
    return { text: readFileSync(fd, 'utf8') };
  } finally {
    closeSync(fd);
  }
}

/** Real path of a file, or of its directory and name when the file does not exist yet. */
function realTarget(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return resolve(path);
    }
  }
}

function fileIdentity(path: string): string | undefined {
  try {
    const stat = statSync(path);
    return `${String(stat.dev)}:${String(stat.ino)}`;
  } catch {
    return undefined;
  }
}

/** Stop when a written path is an input of the build or another written path. Nothing is written before this check. */
export function checkCollisions(inputs: readonly string[], written: readonly string[]): void {
  const inputPaths = new Set(inputs.map(realTarget));
  const inputIds = new Set(inputs.map(fileIdentity).filter((id) => id !== undefined));
  const seenPaths = new Set<string>();
  const seenIds = new Set<string>();
  for (const path of written) {
    const real = realTarget(path);
    const id = fileIdentity(path);
    if (inputPaths.has(real) || (id !== undefined && inputIds.has(id))) throw new Error(`Записываемый файл совпадает с входным файлом: ${path}`);
    if (seenPaths.has(real) || (id !== undefined && seenIds.has(id))) throw new Error(`Два записываемых файла совпадают: ${path}`);
    seenPaths.add(real);
    if (id !== undefined) seenIds.add(id);
  }
}

type Resolved = {
  input: string;
  metadata: string;
  output: string;
  cover: string | undefined;
  cssEpub: string[];
  cssHtml: string[];
  cssFb2: string[];
  referenceDoc: string;
  targets: Target[];
  mode: Mode;
  typografPath: string;
  typografWhitelist: TypografWhitelist;
  typografGenerated: boolean;
  typst: string | undefined;
  /** The version increment from --bump or rebook.bump, or undefined. */
  bump: Bump | undefined;
  /** The date from --book-date or rebook.book-date, with auto already replaced by the current date. */
  bookDate: string | undefined;
};

/**
 * Find the Typograf Core whitelist: load an existing file next to the manuscript, or build a new one
 * from the chosen profile. The profile question runs only when no whitelist exists yet, so a later
 * build with the same files never asks it again and never overwrites a reviewed configuration.
 * A new whitelist is not written here: it goes to disk with the results, after the confirmation
 * and a successful build.
 */
async function resolveTypograf(options: BuildOptions, input: string, ask: Asker | undefined, say: Say, cwd: string): Promise<{ path: string; whitelist: TypografWhitelist; generated: boolean }> {
  const path = options.typografRules !== undefined ? resolve(cwd, options.typografRules) : defaultWhitelistPath(input);
  // Check the name and the profile before a question, so a wrong value never leads to a question that is lost.
  checkWhitelistName(path);
  let profile: TypografProfileName | undefined = options.typografProfile !== undefined ? parseTypografProfile(options.typografProfile) : undefined;
  if (exists(path)) {
    const whitelist = loadWhitelistFile(path);
    if (profile !== undefined) say(`--typograf-profile действует только при создании файла правил. Используется существующий файл: ${path}`, 'warning');
    return { path, whitelist, generated: false };
  }
  if (profile === undefined) {
    if (!ask) throw new Error(`Нет файла правил типографирования: ${path}. Укажите --typograf-profile default или --typograf-profile literary-markdown.`);
    const index = await ask.select('Выберите правила типографирования:', [profileLabels.default, profileLabels['literary-markdown']], 0);
    profile = index === 0 ? 'default' : 'literary-markdown';
  }
  return { path, whitelist: buildWhitelist(profile), generated: true };
}

function parseRebookBump(value: string): Bump {
  try {
    return parseBump(value);
  } catch {
    throw new Error(`Поле rebook.bump в metadata.yaml: укажите major, minor или patch.`);
  }
}

/** Replace auto with the current local date. Check the form before any question. */
function resolveBookDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const date = value === autoDate ? localDate() : value;
  if (!isIsoDate(date)) throw new Error(`Некорректная дата книги: ${value}. Нужен формат ГГГГ-ММ-ДД или auto.`);
  return date;
}

/**
 * Fill the options that are still undefined from `rebook` in `metadata.yaml`. A command-line parameter
 * always wins: this function never replaces a value that the caller already gave.
 */
function mergeBuildConfig(options: BuildOptions, config: RebookConfig): BuildOptions {
  return {
    ...options,
    input: options.input ?? config.input,
    output: options.output ?? config.output,
    cover: options.cover ?? config.cover,
    css: options.css ?? config.css,
    cssEpub: options.cssEpub ?? config.cssEpub,
    cssHtml: options.cssHtml ?? config.cssHtml,
    cssFb2: options.cssFb2 ?? config.cssFb2,
    cssMode: options.cssMode ?? config.cssMode,
    referenceDoc: options.referenceDoc ?? config.referenceDoc,
    formats: options.formats ?? config.formats,
    mode: options.mode ?? config.mode,
    // A --book-version on the command line wins over rebook.bump, the same as any other parameter.
    bump: options.bump ?? (options.bookVersion === undefined && config.bump !== undefined ? parseRebookBump(config.bump) : undefined),
    bookDate: options.bookDate ?? config.bookDate,
    typografRules: options.typografRules ?? config.typografRules,
    typografProfile: options.typografProfile ?? config.typografProfile
  };
}

async function resolveFiles(options: BuildOptions, ask: Asker | undefined, say: Say, emit: Emit, cwd: string, pandoc: Pandoc): Promise<Resolved | undefined> {
  let metadata = resolve(cwd, options.metadata ?? defaultMetadata);
  // The settings in rebook answer the same questions as the options below, so a build asks only what
  // is still unknown after both sources. A missing metadata file has no settings yet: resolveFiles
  // offers to create one further down, before any of the settings questions.
  const config = exists(metadata) ? parseRebookConfig(readMetadataText(metadata)) : {};
  const merged = mergeBuildConfig(options, config);
  const bookDate = resolveBookDate(merged.bookDate);

  let inputValue = merged.input;
  if (inputValue === undefined && ask) inputValue = await askValid(ask, 'Исходный файл Markdown', defaultInput(cwd), fileCheck('input', false), say);
  if (inputValue === undefined || inputValue === '') throw new Error('Укажите исходный файл Markdown.');
  const input = checkFile(resolve(cwd, inputValue), 'input');

  if (!exists(metadata)) {
    if (!ask) throw new Error(`Нет файла метаданных: ${metadata}. Создайте его командой tx-rebook init или укажите --metadata.`);
    say(`Нет файла метаданных: ${metadata}`, 'warning');
    if (!(await ask.confirm(options.dryRun ? 'Показать metadata.yaml, который будет создан?' : 'Создать metadata.yaml сейчас?', true))) return undefined;
    // A dry-run shows the file and stops: the build plan needs a real metadata file.
    const created = await runInit(
      { metadata, title: undefined, author: undefined, lang: undefined, description: undefined, rights: undefined, yes: false, dryRun: options.dryRun },
      ask,
      say,
      emit,
      cwd
    );
    if (!created) return undefined;
    metadata = created;
  }

  // PDF needs typst and a Pandoc with a safe --extract-media. The search for typst runs only when PDF
  // can be in the build: for the default choice and when --formats lists PDF. Without typst or the new
  // Pandoc, the default choice leaves PDF out with a warning, and an explicit choice stops the build.
  let typst: string | undefined;
  let pdfBlocker: { short: string; full: string } | undefined;
  const checkPdf = (explicit: boolean): void => {
    try {
      typst = findTypst();
    } catch (error) {
      // A found typst that cannot run stops only a build that asks for PDF.
      if (explicit) throw error;
      pdfBlocker = { short: 'typst не запускается', full: errorText(error) };
      return;
    }
    if (!typst) pdfBlocker = { short: 'нужен typst', full: `Для PDF нужен typst. Установите его: ${typstInstall}` };
    else if (!supportsPdf(pandoc.version)) {
      pdfBlocker = {
        short: `нужен Pandoc ${minimumPandocForPdf.join('.')}+`,
        full: `Для PDF нужен Pandoc ${minimumPandocForPdf.join('.')} или новее. Установлен ${pandoc.version.join('.')}. Обновите его: brew upgrade pandoc`
      };
    }
  };
  let formats = merged.formats;
  // Settings from rebook count as an explicit choice too, the same as a command-line parameter: a PDF
  // blocker stops the build instead of a silent warning.
  const formatsGiven = formats !== undefined;
  if (formats === undefined) {
    checkPdf(false);
    if (ask) {
      const chosen = await ask.checkbox(
        'Форматы',
        profiles.map((item) => (item.kind === 'pdf' && pdfBlocker ? { label: `${item.label} (${pdfBlocker.short})`, checked: false } : { label: item.label, checked: true }))
      );
      formats = chosen.map((index) => profiles[index]?.key ?? '').join(',');
    } else {
      formats = profiles
        .filter((item) => item.kind !== 'pdf' || !pdfBlocker)
        .map((item) => item.key)
        .join(',');
      if (pdfBlocker) say(`PDF не будет собран. ${pdfBlocker.full}`, 'warning');
    }
  }
  const targets = resolveFormats(formats, pandoc.writers);
  if (targets.some((item) => item.kind === 'pdf')) {
    if (formatsGiven) checkPdf(true);
    if (pdfBlocker) throw new Error(pdfBlocker.full);
  }

  let modeValue = merged.mode;
  if (modeValue === undefined && ask) modeValue = (await ask.select('Тип сборки', ['Beta — с пометкой черновика', 'Production — финальная'], 0)) === 0 ? 'beta' : 'production';
  const mode = parseMode(modeValue ?? 'beta');

  const covered = targets.filter((item) => item.kind === 'epub' || item.kind === 'fb2').map((item) => item.label);
  const coverFormats = covered.join(' и ');
  let coverValue = merged.cover;
  if (coverValue === undefined && ask && covered.length) coverValue = await askValid(ask, `Обложка ${coverFormats} (пусто — без обложки)`, defaultCover(cwd), fileCheck('cover', true), say);
  const cover = coverValue ? checkFile(resolve(cwd, coverValue), 'cover') : undefined;
  if (!cover && covered.length) say(`Обложка не указана. ${coverFormats} ${covered.length > 1 ? 'будут' : 'будет'} без обложки.`, 'warning');
  if (cover && targets.some((item) => item.kind === 'fb2') && !/\.(?:jpe?g|png)$/i.test(cover)) say('Читалки FB2 обычно показывают обложку только в JPEG или PNG.', 'warning');

  const assets = assetDirectory();
  const epubUsed = targets.some((item) => item.kind === 'epub');
  const htmlUsed = targets.some((item) => item.kind === 'html');
  const fb2Used = targets.some((item) => item.kind === 'fb2');
  const usesDocx = targets.some((item) => item.kind === 'docx');
  let cssValue = merged.css;
  const cssEpubValue = merged.cssEpub;
  const cssHtmlValue = merged.cssHtml;
  const cssFb2Value = merged.cssFb2;
  let referenceValue = merged.referenceDoc;
  // --css-epub, --css-html, and --css-fb2 are CLI/config-only overrides for one format; the shared question below
  // only fills the remaining gap, for example when --css-epub already covers EPUB but HTML has nothing yet.
  const askCss = cssValue === undefined && ((epubUsed && cssEpubValue === undefined) || (htmlUsed && cssHtmlValue === undefined) || (fb2Used && cssFb2Value === undefined));
  const askReference = referenceValue === undefined && usesDocx;
  if (ask && (askCss || askReference) && (await ask.select('Оформление', ['Встроенное', 'Свои файлы'], 0)) === 1) {
    if (askCss) cssValue = await askValid(ask, 'Файл CSS для EPUB, HTML и FB2 (пусто — встроенный)', '', fileCheck('css', true), say);
    if (askReference) referenceValue = await askValid(ask, 'Шаблон reference.docx (пусто — встроенный)', '', fileCheck('referenceDoc', true), say);
  }
  // Each format gets a cascade of stylesheets, in link order: the built-in stylesheets, the shared --css,
  // then the format's own --css-epub, --css-html, or --css-fb2. A later file wins a cascade tie, so a format file
  // only needs the rules that differ from the shared file, and the shared file only needs the rules that
  // differ from the built-in one. override drops the built-in file and keeps the rest of the chain.
  // The DOCX template has no such flag: --reference-doc already keeps the unset styles of the built-in template.
  // A format file never reaches another format.
  const hasCustomCss = Boolean(cssValue) || Boolean(cssEpubValue) || Boolean(cssHtmlValue) || Boolean(cssFb2Value);
  let cssModeValue = merged.cssMode;
  if (hasCustomCss && cssModeValue === undefined && ask) {
    cssModeValue = (await ask.select('Свой CSS', ['Дополняет встроенный', 'Заменяет встроенный'], 0)) === 0 ? 'extend' : 'override';
  }
  const cssMode = parseCssMode(cssModeValue ?? 'extend');
  if (!hasCustomCss && merged.cssMode !== undefined) say('--css-mode действует только вместе со своим CSS (--css, --css-epub, --css-html или --css-fb2). Используется встроенный CSS.', 'warning');
  // The built-in chain of each format is common.css, then the file of the format, which has only the rules
  // that differ for that format.
  const builtinCss = (name: string): string[] => [checkFile(join(assets, 'common.css'), 'css'), checkFile(join(assets, name), 'css')];
  const sharedCss = cssValue ? checkFile(resolve(cwd, cssValue), 'css') : undefined;
  const cssChain = (builtin: string[], formatValue: string | undefined): string[] => {
    const formatCss = formatValue ? checkFile(resolve(cwd, formatValue), 'css') : undefined;
    const custom = [sharedCss, formatCss].filter((path): path is string => path !== undefined);
    // The same file twice adds nothing to the cascade: keep its first, earlier position.
    const chain = custom.length === 0 || cssMode === 'extend' ? [...builtin, ...custom] : custom;
    return chain.filter((path, index) => chain.indexOf(path) === index);
  };
  const cssEpub = cssChain(builtinCss('epub.css'), cssEpubValue);
  const cssHtml = cssChain(builtinCss('html.css'), cssHtmlValue);
  const cssFb2 = cssChain(builtinCss('fb2.css'), cssFb2Value);
  // builtinReferenceDoc selects the built-in template on purpose, so the interactive build does not ask about it.
  // A template file cannot have this name, because a template must have the .docx extension.
  const customReference = referenceValue && referenceValue !== builtinReferenceDoc ? resolve(cwd, referenceValue) : undefined;
  const referenceDoc = checkFile(customReference ?? join(assets, 'reference.docx'), 'referenceDoc');

  let outputValue = merged.output;
  if (outputValue === undefined && ask) outputValue = await askValid(ask, 'Выходной каталог', defaultOutput, (value) => (value === '' ? 'Укажите каталог.' : undefined), say);
  const output = resolve(cwd, outputValue ?? defaultOutput);
  checkOutputDirectory(output);
  const typograf = await resolveTypograf(merged, input, ask, say, cwd);
  return {
    input,
    metadata,
    output,
    cover,
    cssEpub,
    cssHtml,
    cssFb2,
    referenceDoc,
    targets,
    mode,
    typografPath: typograf.path,
    typografWhitelist: typograf.whitelist,
    typografGenerated: typograf.generated,
    typst,
    bump: merged.bump,
    bookDate
  };
}

function readMetadata(pandoc: Pandoc, path: string, dataDir: string): BookMetadata {
  const result = runChecked(
    pandoc.path,
    [`--data-dir=${dataDir}`, '--from=markdown', '--to=json', `--metadata-file=${path}`],
    { cwd: dirname(path), input: '', timeout: 60000 },
    'Pandoc не смог прочитать метаданные'
  );
  return parseMetadata(result.stdout);
}

/** Version and date: from options, from questions, or from the file. Values change only through this step. */
async function resolveChanges(options: BuildOptions, files: Resolved, ask: Asker | undefined, say: Say, meta: BookMetadata): Promise<{ version: string; date: string; changes: MetadataChanges }> {
  let version = options.bookVersion;
  if (version === undefined && files.bump !== undefined) {
    if (!meta.version) throw new Error('В metadata.yaml пустое поле version. --bump поднимает существующую версию. Укажите --book-version, например 0.1.0.');
    version = bumpVersion(meta.version, files.bump);
  }
  if (version === undefined && ask)
    version = await askValid(ask, 'Версия книги', meta.version || '0.1.0', (value) => (isSemver(value) ? undefined : 'Нужна версия SemVer, например 1.2.3 или 1.2.3-beta.1.'), say);
  version ??= meta.version;
  if (!version) throw new Error('В metadata.yaml пустое поле version. Укажите --book-version, например 0.1.0.');
  if (!isSemver(version)) throw new Error(`Некорректная версия книги: ${version}. Нужен формат SemVer, например 1.2.3.`);

  let date = files.bookDate;
  // localDate() always returns a non-empty value, so it is the real default; meta.date never applies here.
  if (date === undefined && ask) date = await askValid(ask, 'Дата книги (ГГГГ-ММ-ДД)', localDate(), (value) => (isIsoDate(value) ? undefined : 'Нужна дата в формате ГГГГ-ММ-ДД.'), say);
  date ??= meta.date;
  if (!date) throw new Error('В metadata.yaml пустое поле date. Укажите --book-date в формате ГГГГ-ММ-ДД.');
  if (!isIsoDate(date)) throw new Error(`Некорректная дата книги: ${date}. Нужен формат ГГГГ-ММ-ДД.`);

  const changes: MetadataChanges = {};
  // A new version also replaces ibooks.version. An unchanged version keeps a mismatch, and the check reports it.
  if (version !== meta.version) changes.version = version;
  if (date !== meta.date) changes.date = date;
  return { version, date, changes };
}

function checkMetadata(meta: BookMetadata): void {
  if (!meta.title) throw new Error('В metadata.yaml нет title.');
  if (!meta.identifiers.length) throw new Error('В metadata.yaml нет identifier. Добавьте его, например urn:uuid:… (tx-rebook init создаёт его сам).');
  if (meta.empty.length) throw new Error(`Пустые поля в metadata.yaml: ${meta.empty.join(', ')}. Заполните их или удалите.`);
}

/** Build the book. Return the result paths. */
export async function runBuild(options: BuildOptions, ask: Asker | undefined, say: Say, emit: Emit, cwd = process.cwd()): Promise<string[]> {
  const pandoc = findPandoc(cwd);
  say(`Pandoc ${pandoc.version.join('.')}: ${pandoc.path}`, 'muted');
  const files = await resolveFiles(options, ask, say, emit, cwd, pandoc);
  if (!files) {
    say(options.dryRun ? 'Dry-run: книга не собрана, файлы не изменены.' : 'Отменено.', options.dryRun ? 'success' : undefined);
    return [];
  }
  const formattedPath = formattedManuscriptPath(files.input);
  // A private directory keeps the temporary input, metadata copies, and unfinished results.
  const work = mkdtempSync(join(tmpdir(), 'tx-rebook-'));
  // Ctrl+C reaches Pandoc too. Without this handler, Node.js would stop before the cleanup.
  let interrupted = false;
  const onSignal = (): void => {
    interrupted = true;
  };
  process.on('SIGINT', onSignal);
  try {
    const dataDir = join(work, 'data');
    // Pandoc output for PDF and the image copies. typst reads files only in this directory.
    const pdfRoot = join(work, 'pdf');
    // Empty package directories for typst, outside the root and inside the work directory.
    const typstPackages = join(work, 'typst-packages');
    mkdirSync(dataDir, { mode: 0o700 });

    // Validate a copy, so that the checked text is the text that the build and the update use.
    const original = readMetadataText(files.metadata);
    const sourceCopy = join(work, 'source-metadata.yaml');
    writeFileSync(sourceCopy, original, { flag: 'wx', mode: 0o600 });
    const before = readMetadata(pandoc, sourceCopy, dataDir);
    if (!before.title) throw new Error('В metadata.yaml нет title.');
    const { version, date, changes } = await resolveChanges(options, files, ask, say, before);
    const changed = changes.version !== undefined || changes.date !== undefined;
    const buildMetadata = join(work, 'metadata.yaml');
    writeFileSync(buildMetadata, changed ? updateMetadataText(original, changes) : original, { flag: 'wx', mode: 0o600 });
    const meta = changed ? readMetadata(pandoc, buildMetadata, dataDir) : before;
    if (changed) {
      // The line update must change only version, date, and ibooks.version. Pandoc reads both texts for the comparison.
      const other = changedFields(before.raw, meta.raw);
      if (other.length) throw new Error(`Замена version или date изменила бы другие поля metadata.yaml: ${other.join(', ')}. Измените version и date вручную.`);
      if (meta.version !== version || meta.date !== date) throw new Error('Не удалось записать version или date в metadata.yaml. Измените их вручную.');
      // Check before the build that the update can replace the file, so a refusal does not come after the results.
      checkMetadataUpdate(files.metadata, original);
    }
    checkMetadata(meta);
    if (meta.ibooksVersion !== undefined && meta.ibooksVersion !== version) throw new Error(`ibooks.version (${meta.ibooksVersion}) не совпадает с version (${version}).`);

    const stem = outputStem(meta.title, version, files.mode);
    const plan = files.targets.map((target) => ({
      target,
      output: join(files.output, `${stem}.${target.extension}`),
      temporary: join(work, `result-${target.key.replace(/[^a-z0-9]/g, '_')}.${target.extension}`)
    }));
    // A written file must never replace an input of the same build, and two written files must not share a path.
    // The check compares real paths and, for existing files, the device and inode, so another spelling of a
    // path, a link in a directory name, or a hard link cannot hide a collision.
    const protectedInputs = [
      files.input,
      files.metadata,
      ...files.cssEpub,
      ...files.cssHtml,
      ...files.cssFb2,
      files.referenceDoc,
      files.cover,
      files.typografGenerated ? undefined : files.typografPath
    ].filter((path): path is string => path !== undefined);
    const writtenPaths = [...plan.map((item) => item.output), formattedPath, ...(files.typografGenerated ? [files.typografPath] : [])];
    checkCollisions(protectedInputs, writtenPaths);
    const existing = plan.filter((item) => targetState(item.output) === 'file');

    say('');
    say(meta.title, 'strong');
    say(`  Исходник:   ${files.input}`);
    say(`  Типограф:   ${files.typografPath}${files.typografGenerated ? ' (будет создан после сборки)' : ''}, правил: ${String(files.typografWhitelist.enabledRules.length)}`);
    say(`  Манускрипт: ${formattedPath}`, 'muted');
    say(`  Метаданные: ${files.metadata}`);
    say(`  Версия:     ${version}${changes.version !== undefined ? ` (было: ${before.version || 'пусто'})` : ''}`);
    say(`  Дата:       ${date}${changes.date !== undefined ? ` (было: ${before.date || 'пусто'})` : ''}`);
    say(`  Сборка:     ${files.mode}`);
    say(`  Обложка:    ${files.cover ?? 'нет'}`);
    say(`  Каталог:    ${files.output}`);
    for (const item of plan) say(`  ${item.target.label.padEnd(5)} → ${item.output}${existing.includes(item) ? ' (будет перезаписан)' : ''}`);
    if (changed) say('  metadata.yaml получит новые version/date после успешной сборки.', 'muted');

    // --overwrite allows the replacement of any result path. A confirmation covers only the files in the plan above.
    let confirmed = false;
    if (existing.length && !options.overwrite) {
      if (!ask || options.dryRun) {
        if (!options.dryRun) throw new Error('Файлы результата уже существуют. Используйте --overwrite или другой --output.');
        say('Файлы результата уже существуют. Для сборки нужен --overwrite.', 'warning');
      } else if (await ask.confirm('Перезаписать существующие файлы?', false)) confirmed = true;
      else {
        say('Отменено.');
        return [];
      }
    }

    // The formatted manuscript and a new whitelist go to disk in the same step as the results, so a
    // cancellation or a failure leaves them unchanged. The formatted file does not depend on --overwrite.
    // A new formatted file always gets mode 0600, independently of the umask and of the manuscript mode.
    // The manuscript can have an ACL that restricts other accounts, and the copy cannot get that ACL.
    // A replaced formatted file keeps only the bits that both the old file and 0600 allow.
    const source = readSource(files.input);
    const formattedCopy = join(work, 'formatted-input.md');
    const whitelistCopy = join(work, 'typograf.rules.json');
    const placements: Placement[] = [
      ...plan.map((item) => ({ source: item.temporary, target: item.output, replace: options.overwrite || (confirmed && existing.includes(item)) })),
      { source: formattedCopy, target: formattedPath, replace: true, mode: 0o600 },
      ...(files.typografGenerated ? [{ source: whitelistCopy, target: files.typografPath, replace: false }] : [])
    ];
    if (!options.dryRun) checkTargets(placements);

    const buildDate = localDate();
    // Pandoc reads a private copy of the formatted text, not the file next to the manuscript,
    // so a change of that file during the build cannot reach the results.
    const input = files.mode === 'beta' ? join(work, 'beta-input.md') : formattedCopy;
    const context: PandocContext = {
      dataDir,
      metadata: buildMetadata,
      filter: join(assetDirectory(), 'scene-breaks.lua'),
      cssEpub: files.cssEpub,
      cssHtml: files.cssHtml,
      referenceDoc: files.referenceDoc,
      pdfDefaults: join(assetDirectory(), 'pdf.yaml'),
      pdfStyles: join(assetDirectory(), 'pdf.typ'),
      cover: files.cover,
      mode: files.mode,
      resourcePath: dirname(files.input),
      input
    };
    if (options.dryRun) {
      for (const item of plan) {
        if (item.target.kind !== 'pdf') {
          say(`[dry-run] ${printable('pandoc', pandocArguments(item.target, context, item.output))}`, 'muted');
          continue;
        }
        const markup = join(pdfRoot, 'book.typ');
        say(`[dry-run] ${printable('pandoc', pandocArguments(item.target, context, markup))}`, 'muted');
        say(`[dry-run] ${printable('typst', typstArguments(pdfRoot, typstPackages, markup, item.output))}`, 'muted');
      }
      say('Dry-run: книга не собрана, файлы не изменены.', 'success');
      return [];
    }
    // No final "build?" question: the user already chose every value, and Ctrl+C stops the build before
    // any file changes. A replacement of an existing result still needs its own confirmation above.

    // Typograf Core runs once over the untouched source. An error here stops the build before Pandoc
    // runs. The previous formatted manuscript, if any, stays on disk, and the build never reads it.
    say('Типографирование…', 'accent');
    let formattedText: string;
    try {
      formattedText = typografExecute(source.text, files.typografWhitelist);
    } catch (error) {
      throw new Error(`Typograf не смог обработать манускрипт: ${errorText(error)}. Файлы результата не изменены.`, { cause: error });
    }
    writeFileSync(formattedCopy, formattedText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (files.typografGenerated) writeFileSync(whitelistCopy, renderWhitelist(files.typografWhitelist), { encoding: 'utf8', flag: 'wx', mode: 0o600 });

    if (files.mode === 'beta') writeBetaInput(formattedCopy, betaNotice(meta.title, version, buildDate, meta.lang), work);
    for (const item of plan) {
      say(`Сборка ${item.target.label}…`, 'accent');
      const pdf = item.target.kind === 'pdf';
      if (pdf) {
        mkdirSync(pdfRoot, { mode: 0o700 });
        for (const name of ['local', 'cache']) mkdirSync(join(typstPackages, name), { recursive: true, mode: 0o700 });
      }
      const markup = join(pdfRoot, 'book.typ');
      const result = run(pandoc.path, pandocArguments(item.target, context, pdf ? markup : item.temporary), { cwd: pdf ? pdfRoot : dirname(files.input) });
      if (interrupted || result.signal) throw new Error('Сборка прервана. Файлы результата не изменены.');
      if (result.stderr.trim()) say(lastLines(result.stderr, 20), 'muted');
      if (result.status !== 0) throw new Error(`Pandoc завершился с кодом ${String(result.status)} для ${item.target.label}. Файлы результата не изменены.`);
      if (item.target.kind === 'fb2') embedFb2Stylesheet(item.temporary, files.cssFb2);
      if (!pdf) continue;
      if (!files.typst) throw new Error(`Для PDF нужен typst. Установите его: ${typstInstall}`);
      let compiled;
      try {
        compiled = run(files.typst, typstArguments(pdfRoot, typstPackages, markup, item.temporary), { cwd: pdfRoot });
      } catch (error) {
        throw new Error(`typst не запустился: ${errorText(error)}. Файлы результата не изменены.`, { cause: error });
      }
      if (interrupted || compiled.signal) throw new Error('Сборка прервана. Файлы результата не изменены.');
      if (compiled.status !== 0) throw new Error(`typst завершился с кодом ${String(compiled.status)}. Файлы результата не изменены.\n${lastLines(compiled.stderr, 20)}`);
      if (compiled.stderr.trim()) say(lastLines(compiled.stderr, 20), 'muted');
    }

    const epubcheck = plan.some((item) => item.target.extension === 'epub') ? findEpubcheck() : undefined;
    for (const item of plan.filter((entry) => entry.target.extension === 'epub')) {
      if (!epubcheck) {
        say('EPUBCheck не найден, проверка EPUB пропущена. Установка: brew install epubcheck', 'warning');
        break;
      }
      say(`EPUBCheck ${item.target.label}…`, 'accent');
      let result;
      try {
        result = run(epubcheck, [item.temporary], { cwd: work });
      } catch (error) {
        // Only a missing EPUBCheck skips the check. A found tool that fails to start or exceeds the time limit stops the build.
        throw new Error(`EPUBCheck не выполнил проверку: ${errorText(error)}. Файлы результата не изменены.`, { cause: error });
      }
      if (interrupted || result.signal) throw new Error('Проверка прервана. Файлы результата не изменены.');
      const report = lastLines(`${result.stdout}\n${result.stderr}`, 30);
      if (result.status !== 0) throw new Error(`EPUBCheck нашёл ошибки. Файлы результата не изменены.\n${report}`);
      if (report) say(report, 'muted');
    }

    // The new metadata text is ready before the results move. The rename of metadata.yaml is the last step,
    // and its failure brings the old results back.
    let update: PreparedUpdate | undefined;
    try {
      if (changed) update = prepareMetadataUpdate(files.metadata, original, changes);
      const prepared = update;
      createOutputDirectory(files.output);
      const kept = placeFiles(placements, () => {
        if (prepared) commitMetadataUpdate(prepared);
      });
      for (const path of kept) say(`Не удалось удалить копию прежнего файла: ${path}`, 'warning');
    } finally {
      if (update) discardMetadataUpdate(update);
    }
    if (changed) {
      say(`metadata.yaml обновлён: ${[changes.version !== undefined ? `version ${version}` : '', changes.date !== undefined ? `date ${date}` : ''].filter(Boolean).join(', ')}.`, 'muted');
    }
    say('✓ Готово', 'success');
    for (const item of plan) {
      if (ask) say(`  ${item.output}`);
      else emit(item.output);
    }
    return plan.map((item) => item.output);
  } finally {
    process.removeListener('SIGINT', onSignal);
    rmSync(work, { recursive: true, force: true });
  }
}

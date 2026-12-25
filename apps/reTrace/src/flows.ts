// The four operations: generate, identify, clean, and status.
// Data processing is in the other modules. This module joins them, asks questions, and writes files.
import { randomBytes } from 'node:crypto';
import { basename, dirname, extname, join, resolve } from 'node:path';

import { Allocator, type Capacity, conflicts, type Option, type Space } from '@reTrace/allocate';
import { type Config, noticeFor, parseConfig } from '@reTrace/config';
import { acquireLock, checkNewFile, exists, limits, publishNew, readText, removeQuietly, replaceAtomic, samePlace, sha256, type TextFile, writeNew, writeTemporary } from '@reTrace/files';
import { type Analysis, type CopyResult, identify, type PointState } from '@reTrace/identify';
import { clean, type Manuscript, matchLineEnds, parseManuscript, render } from '@reTrace/markup';
import { normalizeText } from '@reTrace/normalize';
import type { Asker } from '@reTrace/prompts';
import {
  checkBookVersion,
  checkRecipient,
  contextLength,
  copyIdPattern,
  type CopyRecord,
  emptyRegistry,
  type FingerprintEntry,
  fingerprintOf,
  parseRegistry,
  type Registry,
  serializeRegistry,
  withRecordHash
} from '@reTrace/registry';

export const defaultConfig = 'retrace.yml';
export const defaultRegistry = 'retrace-registry.json';
const lockTimeoutMs = 30_000;

export type Tone = 'plain' | 'accent' | 'muted' | 'strong' | 'success' | 'warning' | 'error';
export type Say = (text: string, tone?: Tone) => void;

export type GenerateOptions = {
  input: string | undefined;
  config: string | undefined;
  registry: string | undefined;
  recipient: string | undefined;
  bookVersion: string | undefined;
  output: string | undefined;
  notice: boolean;
  createRegistry: boolean;
  dryRun: boolean;
  yes: boolean;
};
export type IdentifyOptions = { input: string | undefined; registry: string | undefined };
export type CleanOptions = { input: string | undefined; output: string | undefined; dryRun: boolean; yes: boolean };
export type StatusOptions = { input: string | undefined; config: string | undefined; registry: string | undefined };

/** The manuscript, the configuration, and the combination space that they give. */
export type Work = { source: TextFile; manuscript: Manuscript; configFile: TextFile; config: Config; space: Space };

/** Check that the markup and the configuration agree, and make the combination space. */
export function makeSpace(manuscript: Manuscript, config: Config): Space {
  const ids = manuscript.controlPoints.map((point) => point.id);
  for (const id of config.controlPoints.keys()) if (!ids.includes(id)) throw new Error(`КТ ${id} есть в конфигурации, но её нет в манускрипте.`);
  const options = manuscript.controlPoints.map((point): Option[] => {
    const variations = config.controlPoints.get(point.id);
    if (!variations) throw new Error(`КТ ${point.id} (строка ${point.line}) есть в манускрипте, но её нет в конфигурации.`);
    const original = normalizeText(point.original);
    if (original === '') throw new Error(`КТ ${point.id} (строка ${point.line}): текст пуст после нормализации.`);
    return variations.map((variation, index): Option => {
      if (variation.original) return { original: true, text: point.original, normalized: original };
      const normalized = normalizeText(variation.text);
      if (normalized === original) throw new Error(`КТ ${point.id}, вариация ${index + 1}: текст совпадает с исходным. Используйте "original: true".`);
      return { original: false, text: variation.text, normalized };
    });
  });
  return { ids, options };
}

/** Read and check the manuscript and the configuration. */
export function loadWork(input: string, configPath: string): Work {
  const source = readText(input, limits.manuscript, 'Манускрипт');
  const manuscript = parseManuscript(source.text);
  if (manuscript.controlPoints.length === 0) throw new Error(`В манускрипте нет контрольных точек: ${source.path}. Отметьте КТ маркерами <!-- retrace:ct:ID:start --> и <!-- retrace:ct:ID:end -->.`);
  const configFile = readText(configPath, limits.config, 'Файл конфигурации');
  const config = parseConfig(configFile.text);
  return { source, manuscript, configFile, config, space: makeSpace(manuscript, config) };
}

/** Read the registry. Return an empty registry and `exists: false` when the file does not exist. */
export function loadRegistry(path: string): { registry: Registry; file: TextFile | undefined } {
  if (!exists(path)) return { registry: emptyRegistry(), file: undefined };
  const file = readText(path, limits.registry, 'Реестр', true);
  return { registry: parseRegistry(file.text), file };
}

function allocatorFor(work: Work, registry: Registry): Allocator {
  return new Allocator(work.space, registry.copies.map(fingerprintOf));
}

function newCopyId(registry: Registry): string {
  for (;;) {
    const id = randomBytes(4).toString('hex');
    if (copyIdPattern.test(id) && !registry.copies.some((copy) => copy.copyId === id)) return id;
  }
}

// Slice by code points so that a context never ends inside a surrogate pair.
function tailChars(text: string, count: number): string {
  return Array.from(text.slice(-count * 2))
    .slice(-count)
    .join('');
}
function headChars(text: string, count: number): string {
  return Array.from(text.slice(0, count * 2))
    .slice(0, count)
    .join('');
}

/** A readable label of an option: the original text, or the variation number N (its position in the configuration). */
export function optionLabel(space: Space, level: number, index: number): string {
  const option = space.options[level]?.[index];
  return option?.original ? 'оригинал' : `вариация ${index + 1}`;
}

function defaultOutput(input: string, recipient: string, copyId: string): string {
  const base = basename(input, extname(input));
  const slug = recipient
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return join(dirname(resolve(input)), `${base}${slug ? `-${slug}` : ''}-${copyId}.md`);
}

function checkOutputPlace(output: string, protectedPaths: readonly { path: string; label: string }[]): void {
  for (const item of protectedPaths) if (samePlace(output, item.path)) throw new Error(`Выходной файл совпадает с файлом «${item.label}»: ${resolve(output)}. Исходные файлы не перезаписываются.`);
  if (extname(output).toLowerCase() !== '.md') throw new Error(`Выходной файл должен иметь расширение .md: ${resolve(output)}`);
}

async function ask(prompts: Asker | undefined, question: string, initial: string, required: boolean): Promise<string> {
  if (!prompts) throw new Error(`${question}: значение не задано.`);
  for (;;) {
    const value = await prompts.text(question, initial);
    if (value !== '' || !required) return value;
  }
}

/** Generate one copy. Return the output path, or undefined for a dry run. */
export async function runGenerate(options: GenerateOptions, prompts: Asker | undefined, say: Say, emit: (line: string) => void): Promise<string | undefined> {
  const input = options.input ?? (prompts ? await ask(prompts, 'Манускрипт (файл .md)', '', true) : undefined);
  if (input === undefined) throw new Error('Укажите манускрипт: tx-retrace generate ФАЙЛ.md');
  const configPath = resolve(options.config ?? defaultConfig);
  const registryPath = resolve(options.registry ?? defaultRegistry);
  const work = loadWork(input, configPath);
  say(`Манускрипт: ${work.source.path}`, 'muted');
  say(`Конфигурация: ${work.configFile.path}`, 'muted');
  say(`Реестр: ${registryPath}`, 'muted');
  const rawRecipient = options.recipient ?? (prompts ? await ask(prompts, 'Получатель (имя, email или псевдоним)', '', true) : undefined);
  if (rawRecipient === undefined) throw new Error('Укажите получателя: --recipient ТЕКСТ.');
  const recipient = checkRecipient(rawRecipient);
  let bookVersion: string | undefined;
  if (options.bookVersion !== undefined) bookVersion = checkBookVersion(options.bookVersion);
  else if (prompts) {
    for (;;) {
      const value = await prompts.text('Версия произведения (пусто — без версии)', '');
      if (value === '') break;
      try {
        bookVersion = checkBookVersion(value);
        break;
      } catch (error) {
        say(error instanceof Error ? error.message : String(error), 'warning');
      }
    }
  }
  const protectedPaths = [
    { path: work.source.path, label: 'манускрипт' },
    { path: configPath, label: 'конфигурация' },
    { path: registryPath, label: 'реестр' },
    { path: `${registryPath}.lock`, label: 'блокировка реестра' }
  ];
  if (samePlace(registryPath, work.source.path) || samePlace(registryPath, configPath)) throw new Error('Реестр не может совпадать с манускриптом или конфигурацией.');
  const registryExists = exists(registryPath);
  if (!registryExists && !options.createRegistry) {
    if (!prompts || options.dryRun) {
      if (!options.dryRun) throw new Error(`Реестр не найден: ${registryPath}. Проверьте путь. Для первого экземпляра добавьте --create-registry.`);
    } else if (!(await prompts.confirm(`Реестр не найден: ${registryPath}. Создать новый реестр?`, false))) throw new Error('Реестр не создан. Проверьте путь к реестру.');
  }
  // The copy identifier for the default file name is preliminary. The final identifier is checked under the lock.
  const preliminary = loadRegistry(registryPath);
  const previewId = newCopyId(preliminary.registry);
  let output = options.output ?? defaultOutput(work.source.path, recipient, previewId);
  if (options.output === undefined && prompts) output = await ask(prompts, 'Выходной файл', output, true);
  output = resolve(output);
  checkOutputPlace(output, protectedPaths);
  checkNewFile(output, 'Выходной файл');
  const noticeText = options.notice && work.config.notice !== undefined ? noticeFor(work.config.notice, recipient) : undefined;
  if (noticeText !== undefined && work.manuscript.notices.length === 0)
    say('В конфигурации есть notice, но в манускрипте нет маркера <!-- retrace:notice -->. Предупреждение не добавлено.', 'warning');

  if (options.dryRun) {
    const allocator = allocatorFor(work, preliminary.registry);
    const capacity = allocator.capacity();
    const combination = allocator.select();
    if (!combination) throw exhausted(capacity);
    say('Пробный запуск: файлы и реестр не изменены, сочетание не зарезервировано.', 'accent');
    say(`Получатель: ${recipient}`);
    say(`Выходной файл: ${output}`);
    work.space.ids.forEach((id, level) => {
      say(`КТ${id}: ${optionLabel(work.space, level, combination[level] ?? -1)}`);
    });
    say(`Свободных сочетаний до генерации: ${capacity.remaining}`);
    say('При реальном запуске сочетание выбирается заново под блокировкой реестра.', 'muted');
    return undefined;
  }

  if (prompts && !options.yes) {
    say(`Получатель: ${recipient}${bookVersion ? `, версия ${bookVersion}` : ''}`);
    say(`Выходной файл: ${output}`);
    if (!(await prompts.confirm('Создать экземпляр и записать его в реестр?', true))) throw new Error('Генерация отменена. Файлы не изменены.');
  }

  const lock = await acquireLock(registryPath, lockTimeoutMs);
  // The work under the lock is synchronous. With these handlers, Node.js delivers SIGINT and SIGTERM only
  // after it, so an interruption cannot leave the lock, a temporary copy, or a half-written registry.
  let interrupted: NodeJS.Signals | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    interrupted ??= signal;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const { registry, file } = loadRegistry(registryPath);
    if (!file && registryExists) throw new Error(`Реестр удалён во время операции: ${registryPath}. Ничего не записано.`);
    const allocator = allocatorFor(work, registry);
    const capacity = allocator.capacity();
    const combination = allocator.select();
    if (!combination) throw exhausted(capacity);
    const replacements = new Map<string, string>();
    work.space.ids.forEach((id, level) => {
      const option = work.space.options[level]?.[combination[level] ?? -1];
      if (!option) throw new Error('Внутренняя ошибка: нет варианта КТ.');
      replacements.set(id, option.original ? option.text : matchLineEnds(work.source.text, option.text));
    });
    const rendered = render(work.manuscript, replacements, noticeText);
    const bytes = Buffer.from(rendered.text, 'utf8');
    const copyId = options.output === undefined && !registry.copies.some((copy) => copy.copyId === previewId) ? previewId : newCopyId(registry);
    const fingerprint = rendered.places.map((place): FingerprintEntry => {
      const point = work.manuscript.controlPoints.find((item) => item.id === place.id);
      if (!point) throw new Error('Внутренняя ошибка: нет КТ.');
      return {
        id: place.id,
        text: rendered.text.slice(place.start, place.end),
        original: point.original,
        before: tailChars(rendered.text.slice(0, place.start), contextLength),
        after: headChars(rendered.text.slice(place.end), contextLength)
      };
    });
    // The record hash covers every field except `status`, so the change to `issued` keeps it.
    const record: CopyRecord = withRecordHash({
      copyId,
      recipient,
      createdAt: new Date().toISOString(),
      bookVersion: bookVersion ?? null,
      sourceHash: work.source.hash,
      configHash: work.configFile.hash,
      outputHash: sha256(bytes),
      output: basename(output),
      status: 'pending',
      fingerprint
    });
    // A last check of the invariant: the new fingerprint conflicts with no registered fingerprint.
    const candidate = fingerprintOf(record);
    const clash = registry.copies.find((copy) => conflicts(candidate, fingerprintOf(copy)));
    if (clash) throw new Error(`Внутренняя ошибка: отпечаток совпадает с экземпляром ${clash.copyId}. Ничего не записано.`);

    // 1. The copy goes into a temporary file next to the output. 2. The registry gets a pending record.
    // 3. The copy gets its name. 4. The record becomes issued. A failure after step 2 keeps the fingerprint used.
    checkNewFile(output, 'Выходной файл');
    const temporary = writeTemporary(output, bytes, 0o644);
    const pending: Registry = { ...registry, copies: [...registry.copies, record] };
    const pendingText = serializeRegistry(pending);
    try {
      if (file) replaceAtomic(registryPath, pendingText, file.hash, 'Реестр');
      else writeNew(registryPath, pendingText, 0o600, 'Реестр');
    } catch (error) {
      removeQuietly(temporary);
      throw error;
    }
    try {
      publishNew(temporary, output, 'Выходной файл');
    } catch (error) {
      removeQuietly(temporary);
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\nОтпечаток экземпляра ${copyId} уже записан в реестр со статусом pending и не будет выдан повторно. Запустите генерацию снова: будет создан новый экземпляр с другим отпечатком.`,
        { cause: error }
      );
    }
    let complete = true;
    try {
      const issued: Registry = { ...pending, copies: pending.copies.map((copy) => (copy.copyId === copyId ? { ...copy, status: 'issued' } : copy)) };
      replaceAtomic(registryPath, serializeRegistry(issued), sha256(pendingText), 'Реестр');
    } catch (error) {
      complete = false;
      say(
        `Экземпляр создан, но статус записи ${copyId} в реестре остался pending: ${error instanceof Error ? error.message : String(error)}. Строки с SHA-256 не выводятся: сначала проверьте экземпляр (README, «Восстановление»).`,
        'warning'
      );
    }
    say('Экземпляр создан.', 'success');
    say(`Экземпляр: ${copyId}`);
    say(`Получатель: ${recipient}`);
    if (bookVersion) say(`Версия произведения: ${bookVersion}`);
    work.space.ids.forEach((id, level) => {
      say(`КТ${id}: ${optionLabel(work.space, level, combination[level] ?? -1)}`, 'muted');
    });
    say(`Осталось сочетаний: ${capacity.remaining - 1n}`, 'muted');
    // The block for the letter to the recipient: only after the copy and the issued record are written.
    // It goes with the other messages, so stdout of --yes keeps only the path. No colors in the block.
    if (complete && record.recordHash) {
      say('');
      for (const line of hashBlock(record.copyId, record.recordHash, record.outputHash)) say(line);
    }
    emit(output);
    return output;
  } finally {
    lock.release();
    // Let a signal that arrived during the work reach the handler before the handler is removed.
    await new Promise((done) => {
      setImmediate(done);
    });
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    if (interrupted) say(`Получен сигнал ${interrupted}. Операция под блокировкой реестра была завершена до остановки.`, 'warning');
  }
}

/** The three lines for a letter to the recipient. Values are full and on one line. */
export function hashBlock(copyId: string, recordHash: string, outputHash: string): string[] {
  return [`Copy ID: ${copyId}`, `Registry entry SHA-256: ${recordHash}`, `Markdown SHA-256: ${outputHash}`];
}

function exhausted(capacity: Capacity): Error {
  return new Error(
    `Свободных сочетаний нет (всего ${capacity.total}, зарезервировано ${capacity.reserved}, недоступно из-за реестра ${capacity.blocked}). Файлы и реестр не изменены. Добавьте вариации в конфигурацию или новые КТ в манускрипт.`
  );
}

const stateLabels: Record<PointState, string> = {
  match: 'совпадение',
  weak: 'текст найден вне своего контекста',
  conflict: 'другой вариант',
  missing: 'не найдено'
};

function describeCandidate(result: CopyResult, say: Say): void {
  const record = result.record;
  say(`Экземпляр: ${record.copyId}${record.status === 'pending' ? ' (pending)' : ''}`, 'strong');
  say(`Получатель: ${record.recipient}`);
  say(`Версия произведения: ${record.bookVersion ?? 'не указана'}`);
  say(`Создан: ${record.createdAt}`, 'muted');
  say('');
  for (const point of result.points) {
    const extra = point.state === 'conflict' ? (point.found === 'original' ? ' (исходный текст)' : ' (вариация другого экземпляра)') : '';
    say(`КТ${point.id}: ${stateLabels[point.state]}${extra}`, point.state === 'match' ? 'success' : point.state === 'conflict' ? 'warning' : 'plain');
  }
  say('');
  say(`Совпадений: ${result.matched} из ${result.total}`);
  say(`Противоречий: ${result.conflicts}`);
  if (result.weak) say(`Найдено вне контекста: ${result.weak}`);
}

const verdictText: Record<Analysis['verdict'], string> = {
  unique: 'Найдено уникальное соответствие.',
  partial: 'Найдено частичное соответствие одному экземпляру. Данных недостаточно для надёжной идентификации.',
  multiple: 'Текст соответствует нескольким экземплярам. Данных недостаточно для идентификации.',
  contradictory: 'Найдены противоречивые совпадения: текст содержит признаки разных вариантов или изменён. Данных недостаточно для идентификации.',
  none: 'Совпадений с зарегистрированными экземплярами не найдено.'
};

/** Analyze a suspect file. Return the analysis. */
export async function runIdentify(options: IdentifyOptions, prompts: Asker | undefined, say: Say): Promise<Analysis> {
  const input = options.input ?? (prompts ? await ask(prompts, 'Проверяемый файл', '', true) : undefined);
  if (input === undefined) throw new Error('Укажите проверяемый файл: tx-retrace identify ФАЙЛ.');
  const registryPath = resolve(options.registry ?? defaultRegistry);
  const suspect = readText(input, limits.manuscript, 'Проверяемый файл');
  if (!exists(registryPath)) throw new Error(`Реестр не найден: ${registryPath}`);
  const { registry } = loadRegistry(registryPath);
  say(`Файл: ${suspect.path}`, 'muted');
  say(`Реестр: ${registryPath} (экземпляров: ${registry.copies.length})`, 'muted');
  say('');
  const analysis = identify(suspect.text, registry.copies);
  say(verdictText[analysis.verdict], analysis.verdict === 'unique' ? 'success' : 'warning');
  say('');
  const shown = analysis.verdict === 'unique' ? analysis.candidates.filter((result) => result.matched === result.total && result.conflicts === 0) : analysis.candidates.slice(0, 5);
  shown.forEach((result, index) => {
    if (analysis.verdict !== 'unique') say(`Кандидат ${index + 1}`, 'accent');
    describeCandidate(result, say);
    say('');
  });
  if (analysis.verdict !== 'unique' && analysis.candidates.length > shown.length) say(`Другие кандидаты: ${analysis.candidates.length - shown.length}.`, 'muted');
  say('Результат показывает соответствие текста зарегистрированному экземпляру. Он не устанавливает ответственность конкретного лица.', 'muted');
  return analysis;
}

/** Remove the markup and keep the original text. */
export async function runClean(options: CleanOptions, prompts: Asker | undefined, say: Say, emit: (line: string) => void): Promise<string | undefined> {
  const input = options.input ?? (prompts ? await ask(prompts, 'Манускрипт (файл .md)', '', true) : undefined);
  if (input === undefined) throw new Error('Укажите манускрипт: tx-retrace clean ФАЙЛ.md');
  const source = readText(input, limits.manuscript, 'Манускрипт');
  const manuscript = parseManuscript(source.text);
  const fallback = join(dirname(source.path), `${basename(source.path, extname(source.path))}-clean.md`);
  let output = options.output ?? fallback;
  if (options.output === undefined && prompts && !options.yes) output = await ask(prompts, 'Выходной файл', output, true);
  output = resolve(output);
  checkOutputPlace(output, [{ path: source.path, label: 'манускрипт' }]);
  checkNewFile(output, 'Выходной файл');
  const text = clean(manuscript);
  if (manuscript.controlPoints.length === 0 && manuscript.notices.length === 0) say('Разметка retrace не найдена. Текст будет скопирован без изменений.', 'warning');
  say(`КТ: ${manuscript.controlPoints.length}, маркеров предупреждения: ${manuscript.notices.length}`, 'muted');
  if (options.dryRun) {
    say(`Пробный запуск: файл ${output} не создан.`, 'accent');
    return undefined;
  }
  writeNew(output, text, 0o644, 'Выходной файл');
  say('Очищенный файл создан. Реестр не изменён.', 'success');
  emit(output);
  return output;
}

export type StatusReport = { errors: string[]; warnings: string[]; capacity?: Capacity };

/** Check the files and show the capacity. Never write. Return the report. */
export async function runStatus(options: StatusOptions, prompts: Asker | undefined, say: Say): Promise<StatusReport> {
  const input = options.input ?? (prompts ? await ask(prompts, 'Манускрипт (файл .md)', '', true) : undefined);
  if (input === undefined) throw new Error('Укажите манускрипт: tx-retrace status ФАЙЛ.md');
  const configPath = resolve(options.config ?? defaultConfig);
  const registryPath = resolve(options.registry ?? defaultRegistry);
  const errors: string[] = [];
  const warnings: string[] = [];
  const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  let manuscript: Manuscript | undefined;
  let config: Config | undefined;
  let registry: Registry | undefined;
  try {
    const source = readText(input, limits.manuscript, 'Манускрипт');
    say(`Манускрипт: ${source.path}`, 'muted');
    manuscript = parseManuscript(source.text);
  } catch (error) {
    errors.push(message(error));
  }
  try {
    config = parseConfig(readText(configPath, limits.config, 'Файл конфигурации').text);
    say(`Конфигурация: ${configPath}`, 'muted');
  } catch (error) {
    errors.push(message(error));
  }
  try {
    const loaded = loadRegistry(registryPath);
    registry = loaded.registry;
    say(`Реестр: ${registryPath}${loaded.file ? '' : ' (не найден, будет создан при первой генерации с --create-registry)'}`, 'muted');
  } catch (error) {
    errors.push(message(error));
  }
  say('');
  let capacity: Capacity | undefined;
  if (manuscript) {
    say(`Контрольных точек: ${manuscript.controlPoints.length}`);
    if (manuscript.controlPoints.length === 0) errors.push('В манускрипте нет контрольных точек.');
    say(`Маркеров предупреждения: ${manuscript.notices.length}`);
  }
  if (manuscript && config) {
    if (config.notice !== undefined && manuscript.notices.length === 0) warnings.push('В конфигурации есть notice, но в манускрипте нет маркера <!-- retrace:notice -->.');
    if (config.notice === undefined && manuscript.notices.length > 0) warnings.push('В манускрипте есть маркер предупреждения, но в конфигурации нет notice: маркер будет удалён.');
    try {
      const space = makeSpace(manuscript, config);
      for (const [level, id] of space.ids.entries()) {
        const options = space.options[level] ?? [];
        say(`  КТ${id}: вариаций ${options.length}${options.some((option) => option.original) ? ' (включая оригинал)' : ''}`);
      }
      if (registry) {
        const allocator = new Allocator(space, registry.copies.map(fingerprintOf));
        capacity = allocator.capacity();
        say('');
        say(`Сочетаний всего: ${capacity.total}`);
        say(`Зарезервировано (исходный текст): ${capacity.reserved}`);
        say(`Использовано в текущей конфигурации: ${capacity.used}`);
        say(`Недоступно из-за реестра: ${capacity.blocked}`);
        say(`Осталось: ${capacity.remaining}`, capacity.remaining > 0n ? 'success' : 'error');
        if (capacity.remaining === 0n) warnings.push('Свободных сочетаний нет. Добавьте вариации или новые КТ.');
        const originals = new Set(manuscript.controlPoints.map((point) => `${point.id}\u0000${normalizeText(point.original)}`));
        const related = registry.copies.some((copy) => copy.fingerprint.some((entry) => originals.has(`${entry.id}\u0000${normalizeText(entry.original)}`)));
        if (registry.copies.length > 0 && !related) warnings.push('Ни одна запись реестра не совпадает с КТ манускрипта по исходному тексту. Проверьте, что реестр относится к этому произведению.');
      }
    } catch (error) {
      errors.push(message(error));
    }
  }
  if (registry) {
    const pending = registry.copies.filter((copy) => copy.status === 'pending');
    say(`Записей в реестре: ${registry.copies.length}${pending.length ? ` (pending: ${pending.length})` : ''}`);
    // The hashes of the other records were checked when the registry was read.
    const unhashed = registry.copies.filter((copy) => copy.recordHash === undefined);
    if (unhashed.length) say(`Записей без хеша (созданы до версии 0.2.0): ${unhashed.length}. Хеш им не добавляется.`, 'muted');
    if (pending.length)
      warnings.push(`Записи со статусом pending: ${pending.map((copy) => copy.copyId).join(', ')}. Их отпечатки заняты. Проверьте, созданы ли файлы этих экземпляров (см. README, «Восстановление»).`);
    const fingerprints = registry.copies.map(fingerprintOf);
    if (fingerprints.length <= 5000) {
      for (let i = 0; i < fingerprints.length; i++) {
        for (let j = i + 1; j < fingerprints.length; j++) {
          const a = fingerprints[i];
          const b = fingerprints[j];
          if (a && b && conflicts(a, b)) warnings.push(`Экземпляры ${registry.copies[i]?.copyId ?? '?'} и ${registry.copies[j]?.copyId ?? '?'} неразличимы по общим КТ.`);
        }
      }
    }
  }
  if (warnings.length) {
    say('');
    for (const warning of warnings) say(`Предупреждение: ${warning}`, 'warning');
  }
  if (errors.length) {
    say('');
    for (const error of errors) say(`Ошибка: ${error}`, 'error');
  }
  return capacity ? { errors, warnings, capacity } : { errors, warnings };
}

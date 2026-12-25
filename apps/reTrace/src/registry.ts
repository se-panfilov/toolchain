// The registry: a local JSON file with one record for each copy of one work.
import { controlPointIdPattern } from '@reTrace/markup';
import { normalizeText } from '@reTrace/normalize';

export const registryFormat = 'tx-retrace-registry';
export const registrySchemaVersion = 1;

/** The fingerprint entry of one control point. The texts are kept as they were at generation. */
export type FingerprintEntry = {
  /** The control point identifier. */
  id: string;
  /** The text of the variation in the copy. */
  text: string;
  /** The original text of the control point in the manuscript. */
  original: string;
  /** Up to `contextLength` characters of the copy before and after the variation. */
  before: string;
  after: string;
};

export type CopyStatus = 'pending' | 'issued';

export type CopyRecord = {
  copyId: string;
  recipient: string;
  /** ISO 8601 time in UTC. */
  createdAt: string;
  bookVersion: string | null;
  sourceHash: string;
  configHash: string;
  outputHash: string;
  /** The file name of the copy, without the directory. */
  output: string;
  /** `pending` until the copy file exists. A pending fingerprint is never given again. */
  status: CopyStatus;
  fingerprint: FingerprintEntry[];
};

export type Registry = { format: typeof registryFormat; schemaVersion: typeof registrySchemaVersion; copies: CopyRecord[] };

export const contextLength = 120;

export class RegistryError extends Error {}

export const copyIdPattern = /^[0-9a-f]{8}$/;
const hashPattern = /^[0-9a-f]{64}$/;
const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const forbidden = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const recordKeys = ['copyId', 'recipient', 'createdAt', 'bookVersion', 'sourceHash', 'configHash', 'outputHash', 'output', 'status', 'fingerprint'];
const entryKeys = ['id', 'text', 'original', 'before', 'after'];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], where: string): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new RegistryError(`${where}: неизвестное поле ${key}.`);
  for (const key of keys) if (!Object.hasOwn(value, key)) throw new RegistryError(`${where}: нет поля ${key}.`);
}

function text(value: unknown, where: string, options: { empty?: boolean; singleLine?: boolean } = {}): string {
  if (typeof value !== 'string') throw new RegistryError(`${where}: ожидается строка.`);
  if (!options.empty && value.trim() === '') throw new RegistryError(`${where}: пустая строка.`);
  const checked = options.singleLine ? value : value.replace(/\r\n|[\n\t]/g, '');
  if (forbidden.test(checked)) throw new RegistryError(`${where}: недопустимые символы.`);
  return value;
}

/** Recipient: a non-empty line up to 256 characters without control or invisible format characters. */
export function checkRecipient(value: string): string {
  const recipient = value.trim();
  if (recipient === '') throw new Error('Идентификатор получателя пуст.');
  if (recipient.length > 256) throw new Error('Идентификатор получателя длиннее 256 символов.');
  if (forbidden.test(recipient)) throw new Error('Идентификатор получателя должен быть одной строкой без управляющих и невидимых символов.');
  return recipient;
}

/** Book version: letters, digits, `.`, `+`, `_`, and `-`, up to 64 characters. It is not changed or increased. */
export function checkBookVersion(value: string): string {
  const version = value.trim();
  if (!/^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/.test(version)) throw new Error('Версия произведения: используйте латинские буквы, цифры, ".", "+", "_" или "-" (до 64 символов), например 1.2.0.');
  return version;
}

/** Make an empty registry. */
export function emptyRegistry(): Registry {
  return { format: registryFormat, schemaVersion: registrySchemaVersion, copies: [] };
}

/** Parse and check the registry text. Each problem stops the operation. */
export function parseRegistry(source: string): Registry {
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new RegistryError(`Реестр повреждён: некорректный JSON (${error instanceof Error ? error.message : 'ошибка'}).`);
  }
  if (!isObject(data)) throw new RegistryError('Реестр повреждён: ожидается объект JSON.');
  if (data.format !== registryFormat) throw new RegistryError(`Это не реестр tx-retrace: поле format должно быть "${registryFormat}".`);
  if (data.schemaVersion !== registrySchemaVersion) throw new RegistryError(`Несовместимая версия реестра: ${String(data.schemaVersion)}. Поддерживается ${registrySchemaVersion}.`);
  exactKeys(data, ['format', 'schemaVersion', 'copies'], 'Реестр');
  if (!Array.isArray(data.copies)) throw new RegistryError('Реестр: copies должен быть массивом.');
  const ids = new Set<string>();
  const copies = (data.copies as unknown[]).map((value, index): CopyRecord => {
    const where = `Реестр, запись ${index + 1}`;
    if (!isObject(value)) throw new RegistryError(`${where}: ожидается объект.`);
    exactKeys(value, recordKeys, where);
    const copyId = text(value.copyId, `${where}, copyId`);
    if (!copyIdPattern.test(copyId)) throw new RegistryError(`${where}: некорректный copyId.`);
    if (ids.has(copyId)) throw new RegistryError(`${where}: copyId ${copyId} повторяется.`);
    ids.add(copyId);
    const recipient = text(value.recipient, `${where}, recipient`, { singleLine: true });
    const createdAt = text(value.createdAt, `${where}, createdAt`);
    if (!isoUtc.test(createdAt) || Number.isNaN(Date.parse(createdAt))) throw new RegistryError(`${where}: createdAt должен быть временем UTC в формате ISO 8601.`);
    const bookVersion = value.bookVersion === null ? null : text(value.bookVersion, `${where}, bookVersion`, { singleLine: true });
    const hashes = ['sourceHash', 'configHash', 'outputHash'].map((key) => {
      const hash = text(value[key], `${where}, ${key}`);
      if (!hashPattern.test(hash)) throw new RegistryError(`${where}: ${key} должен быть SHA-256 в шестнадцатеричном виде.`);
      return hash;
    });
    const output = text(value.output, `${where}, output`, { singleLine: true });
    if (value.status !== 'pending' && value.status !== 'issued') throw new RegistryError(`${where}: status должен быть pending или issued.`);
    if (!Array.isArray(value.fingerprint) || value.fingerprint.length === 0) throw new RegistryError(`${where}: fingerprint должен быть непустым массивом.`);
    const points = new Set<string>();
    const fingerprint = (value.fingerprint as unknown[]).map((entry, position): FingerprintEntry => {
      const place = `${where}, КТ ${position + 1}`;
      if (!isObject(entry)) throw new RegistryError(`${place}: ожидается объект.`);
      exactKeys(entry, entryKeys, place);
      const id = text(entry.id, `${place}, id`);
      if (!controlPointIdPattern.test(id)) throw new RegistryError(`${place}: некорректный идентификатор КТ.`);
      if (points.has(id)) throw new RegistryError(`${place}: КТ ${id} повторяется.`);
      points.add(id);
      const variation = text(entry.text, `${place}, text`);
      if (normalizeText(variation) === '') throw new RegistryError(`${place}: текст пуст после нормализации.`);
      return {
        id,
        text: variation,
        original: text(entry.original, `${place}, original`),
        before: text(entry.before, `${place}, before`, { empty: true }),
        after: text(entry.after, `${place}, after`, { empty: true })
      };
    });
    const [sourceHash = '', configHash = '', outputHash = ''] = hashes;
    return { copyId, recipient, createdAt, bookVersion, sourceHash, configHash, outputHash, output, status: value.status, fingerprint };
  });
  return { format: registryFormat, schemaVersion: registrySchemaVersion, copies };
}

export function serializeRegistry(registry: Registry): string {
  return `${JSON.stringify(registry, null, 2)}\n`;
}

/** The comparison form of a registered fingerprint. */
export function fingerprintOf(record: CopyRecord): Map<string, string> {
  return new Map(record.fingerprint.map((entry) => [entry.id, normalizeText(entry.text)]));
}

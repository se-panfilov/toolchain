// Read and validate the YAML configuration: the notice and the variations of each control point.
import { controlPointIdPattern, hasMarkup } from '@reTrace/markup';
import { normalizeText } from '@reTrace/normalize';
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument, visit } from 'yaml';

export const recipientPlaceholder = '{{recipient}}';

/** One variation: the original text of the control point, or an alternative text. */
export type Variation = { original: true } | { original: false; text: string };

export type Config = {
  schemaVersion: 1;
  /** The notice template, or undefined when the configuration has no notice. */
  notice: string | undefined;
  /** The variations of each control point, in the file order. */
  controlPoints: Map<string, Variation[]>;
};

export class ConfigError extends Error {}

// Control and format characters can hide text or change the terminal. Tab and line feed are permitted.
const forbiddenCharacters = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
function badCharacter(text: string): boolean {
  return forbiddenCharacters.test(text.replace(/\r\n|[\n\t]/g, ''));
}

function fail(message: string): never {
  throw new ConfigError(`Конфигурация: ${message}`);
}

function checkText(text: string, where: string): string {
  if (text.trim() === '') fail(`${where}: текст пуст.`);
  if (badCharacter(text)) fail(`${where}: текст содержит управляющие или невидимые символы.`);
  if (hasMarkup(text)) fail(`${where}: текст содержит служебную разметку retrace.`);
  return text;
}

/**
 * Parse the configuration text. The check is strict: unknown keys, YAML aliases, tags, repeated
 * keys, empty texts, repeated variations, and reTrace markup in texts are errors.
 */
export function parseConfig(source: string): Config {
  const document = parseDocument(source, { schema: 'core', uniqueKeys: true, merge: false, prettyErrors: false, strict: true, stringKeys: true });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) fail(`некорректный YAML: ${problem.message.split('\n')[0] ?? ''}`);
  let alias = false;
  let tag = false;
  visit(document, (_key, node) => {
    if (!isNode(node)) return undefined;
    if (isAlias(node)) alias = true;
    // Only an explicit tag sets this field. The configuration needs no tags.
    if (node.tag !== undefined) tag = true;
    return alias || tag ? visit.BREAK : undefined;
  });
  if (alias) fail('YAML-ссылки (*alias) не поддерживаются.');
  if (tag) fail('теги YAML (!!тип) не поддерживаются.');
  const root = document.contents;
  if (!isMap(root)) fail('ожидается отображение с полями schemaVersion, notice и controlPoints.');
  let schemaVersion: unknown;
  let notice: string | undefined;
  let points: unknown;
  for (const pair of root.items) {
    const key = isScalar(pair.key) ? String(pair.key.value) : undefined;
    if (key === 'schemaVersion') schemaVersion = isScalar(pair.value) ? pair.value.value : undefined;
    else if (key === 'notice') {
      const value = isScalar(pair.value) ? pair.value.value : pair.value;
      if (value === null) notice = undefined;
      else if (typeof value === 'string') notice = checkText(value.replace(/\s+$/u, ''), 'notice');
      else fail('notice должен быть строкой.');
    } else if (key === 'controlPoints') points = pair.value;
    else fail(`неизвестное поле ${key ?? '(не строка)'}.`);
  }
  if (schemaVersion !== 1) fail('schemaVersion должен быть 1.');
  if (!isMap(points) || points.items.length === 0) fail('controlPoints должен содержать хотя бы одну КТ.');
  const controlPoints = new Map<string, Variation[]>();
  for (const pair of points.items) {
    const raw = isScalar(pair.key) ? pair.key.value : undefined;
    const id = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : typeof raw === 'string' ? raw : undefined;
    if (id === undefined || !controlPointIdPattern.test(id)) fail(`недопустимый идентификатор КТ ${String(raw)}.`);
    // YAML 1 and "1" are the same identifier. The parser checks only repeated keys of one type.
    if (controlPoints.has(id)) fail(`КТ ${id} указана повторно.`);
    if (!isSeq(pair.value) || pair.value.items.length === 0) fail(`КТ ${id}: ожидается непустой список вариаций.`);
    const variations: Variation[] = [];
    const texts = new Set<string>();
    let original = false;
    pair.value.items.forEach((item, index) => {
      const where = `КТ ${id}, вариация ${index + 1}`;
      if (!isMap(item) || item.items.length !== 1) fail(`${where}: ожидается "original: true" или "text: ...".`);
      const [entry] = item.items;
      const key = entry && isScalar(entry.key) ? entry.key.value : undefined;
      const value = entry && isScalar(entry.value) ? entry.value.value : undefined;
      if (key === 'original') {
        if (value !== true) fail(`${where}: допустимо только "original: true".`);
        if (original) fail(`КТ ${id}: original указан повторно.`);
        original = true;
        variations.push({ original: true });
      } else if (key === 'text') {
        if (typeof value !== 'string') fail(`${where}: text должен быть строкой.`);
        const text = checkText(value, where);
        const normalized = normalizeText(text);
        if (normalized === '') fail(`${where}: текст пуст после нормализации.`);
        if (texts.has(normalized)) fail(`${where}: такой текст уже есть в КТ ${id} (с учётом типографских различий).`);
        texts.add(normalized);
        variations.push({ original: false, text });
      } else fail(`${where}: неизвестное поле ${String(key)}.`);
    });
    controlPoints.set(id, variations);
  }
  return { schemaVersion: 1, notice, controlPoints };
}

/** Put the recipient into the notice. Markdown and HTML characters of the recipient are escaped. */
export function noticeFor(template: string, recipient: string): string {
  return template.split(recipientPlaceholder).join(escapeMarkdown(recipient));
}

// A backslash escape is valid for each ASCII punctuation character in CommonMark and in Pandoc Markdown.
// Escape the characters that can start HTML, an entity, a link, emphasis, code, a heading, math, or a table cell.
export function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]<>#!|~^$&]/g, '\\$&');
}

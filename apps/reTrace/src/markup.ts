// Parse the reTrace markup of a manuscript and make the output text.
// The parser reads only HTML comments that start with `retrace:`. All other text stays unchanged.

/** A control point identifier: a letter or digit, then letters, digits, `.`, `_`, or `-`. */
export const controlPointIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Each HTML comment whose text starts with `retrace` (any letter case, also after extra dashes) is a reTrace marker.
const markerStart = /<!--[\s-]*retrace/giu;
const controlPointMarker = /^<!--\s*retrace:ct:([^:\s]+):(start|end)\s*-->$/u;
const noticeMarker = /^<!--\s*retrace:notice\s*-->$/u;

type FoundMarker = { marker: string; offset: number } | { unclosed: number };

// Find each marker with a linear scan. A marker without `-->` is reported, because its text would go into the output.
function* markers(text: string): Generator<FoundMarker> {
  markerStart.lastIndex = 0;
  for (let match = markerStart.exec(text); match; match = markerStart.exec(text)) {
    const close = text.indexOf('-->', match.index + 4);
    if (close === -1) {
      yield { unclosed: match.index };
      return;
    }
    const end = close + 3;
    yield { marker: text.slice(match.index, end), offset: match.index };
    markerStart.lastIndex = end;
  }
}

/** A control point of the manuscript: positions in the source text and the original text. */
export type ControlPoint = {
  id: string;
  /** The text between the markers, without changes. */
  original: string;
  /** The 1-based line of the start marker. */
  line: number;
  /** The offsets of the start marker and of the end of the end marker. */
  start: number;
  end: number;
  /** The offsets of the text between the markers. */
  contentStart: number;
  contentEnd: number;
};

export type NoticeMarker = { line: number; start: number; end: number };

export type Manuscript = { text: string; controlPoints: ControlPoint[]; notices: NoticeMarker[] };

export class MarkupError extends Error {}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

/** Find markup in a text. Return true when the text has a reTrace marker of any form. */
export function hasMarkup(text: string): boolean {
  markerStart.lastIndex = 0;
  return markerStart.test(text);
}

/**
 * Read the control points and notice markers. Reject unknown markers, repeated identifiers,
 * unclosed, nested, and overlapping control points, and control points without text.
 */
export function parseManuscript(text: string): Manuscript {
  const controlPoints: ControlPoint[] = [];
  const notices: NoticeMarker[] = [];
  const seen = new Set<string>();
  let open: { id: string; line: number; start: number; contentStart: number } | undefined;
  for (const found of markers(text)) {
    if ('unclosed' in found) throw new MarkupError(`Строка ${lineAt(text, found.unclosed)}: комментарий retrace не закрыт (нет -->).`);
    const { marker, offset } = found;
    const line = lineAt(text, offset);
    if (noticeMarker.test(marker)) {
      if (open) throw new MarkupError(`Строка ${line}: маркер предупреждения внутри КТ ${open.id}.`);
      notices.push({ line, start: offset, end: offset + marker.length });
      continue;
    }
    const parts = controlPointMarker.exec(marker);
    const id = parts?.[1];
    const kind = parts?.[2];
    if (id === undefined || kind === undefined) throw new MarkupError(`Строка ${line}: неизвестный маркер retrace: ${marker.slice(0, 80)}`);
    if (!controlPointIdPattern.test(id)) throw new MarkupError(`Строка ${line}: недопустимый идентификатор КТ "${id}". Используйте латинские буквы, цифры, ".", "_" или "-".`);
    if (kind === 'start') {
      if (open) throw new MarkupError(`Строка ${line}: КТ ${id} начинается внутри КТ ${open.id} (строка ${open.line}). Вложенные и пересекающиеся КТ недопустимы.`);
      if (seen.has(id)) throw new MarkupError(`Строка ${line}: идентификатор КТ ${id} повторяется.`);
      seen.add(id);
      open = { id, line, start: offset, contentStart: offset + marker.length };
      continue;
    }
    if (!open) throw new MarkupError(`Строка ${line}: конец КТ ${id} без начала.`);
    if (open.id !== id) throw new MarkupError(`Строка ${line}: конец КТ ${id}, но открыта КТ ${open.id} (строка ${open.line}). Пересекающиеся КТ недопустимы.`);
    const original = text.slice(open.contentStart, offset);
    if (original.trim() === '') throw new MarkupError(`Строка ${open.line}: КТ ${id} не содержит текста.`);
    controlPoints.push({ id, original, line: open.line, start: open.start, end: offset + marker.length, contentStart: open.contentStart, contentEnd: offset });
    open = undefined;
  }
  if (open) throw new MarkupError(`Строка ${open.line}: КТ ${open.id} не закрыта.`);
  return { text, controlPoints, notices };
}

/** A replacement of one control point in the output. */
export type Replacement = { id: string; text: string };

/** The position of a control point text in the output. */
export type OutputPlace = { id: string; start: number; end: number };

/**
 * Make the output text. Each control point gets its replacement text, the markers are removed,
 * and each notice marker gets the notice text, or is removed when `notice` is undefined.
 * The text outside the markers does not change.
 */
export function render(manuscript: Manuscript, replacements: ReadonlyMap<string, string>, notice: string | undefined): { text: string; places: OutputPlace[] } {
  type Edit = { start: number; end: number; text: string; id?: string };
  const edits: Edit[] = [
    ...manuscript.controlPoints.map((point) => {
      const text = replacements.get(point.id);
      if (text === undefined) throw new Error(`Нет текста для КТ ${point.id}.`);
      return { start: point.start, end: point.end, text, id: point.id };
    }),
    ...manuscript.notices.map((marker) => ({ start: marker.start, end: marker.end, text: notice ?? '' }))
  ].sort((a, b) => a.start - b.start);
  const places: OutputPlace[] = [];
  let output = '';
  let position = 0;
  for (const edit of edits) {
    output += manuscript.text.slice(position, edit.start);
    if (edit.id !== undefined) places.push({ id: edit.id, start: output.length, end: output.length + edit.text.length });
    output += edit.text;
    position = edit.end;
  }
  output += manuscript.text.slice(position);
  if (hasMarkup(output)) throw new Error('Результат содержит разметку retrace. Файл не записан.');
  return { text: output, places };
}

/** Remove all markup and keep the original control point text. */
export function clean(manuscript: Manuscript): string {
  return render(manuscript, new Map(manuscript.controlPoints.map((point) => [point.id, point.original])), undefined).text;
}

/** Use CRLF line ends in a replacement when the manuscript uses them. */
export function matchLineEnds(manuscriptText: string, text: string): string {
  const crlf = (manuscriptText.match(/\r\n/g) ?? []).length;
  const lf = (manuscriptText.match(/\n/g) ?? []).length;
  if (crlf === 0 || crlf * 2 < lf) return text;
  return text.replace(/\r?\n/g, '\r\n');
}

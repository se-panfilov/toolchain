// Compare a suspect text with the registered fingerprints.
// The result is a match between a text and registered copies. It is not a proof of who distributed the text.
import { normalizeDehyphenated, normalizeText } from '@reTrace/normalize';
import type { CopyRecord } from '@reTrace/registry';

/**
 * - `match`: the variation is in the text, and the known context agrees on each side.
 * - `weak`: the variation is in the text, but not in its context. The phrase can occur in another place.
 * - `ambiguous`: the variation is in its context at more than one place that the order of the other matched
 *   points allows. The text does not show which place is the control point, so the point is not a match.
 * - `conflict`: another known text of this control point (the original or another variation) is in the context.
 * - `missing`: no known text of this control point is in its context.
 */
export type PointState = 'match' | 'weak' | 'ambiguous' | 'conflict' | 'missing';

export type PointResult = { id: string; state: PointState; found?: 'original' | 'variation' };

export type CopyResult = { record: CopyRecord; points: PointResult[]; matched: number; conflicts: number; weak: number; ambiguous?: number; total: number };

export type Verdict = 'unique' | 'partial' | 'multiple' | 'contradictory' | 'none';

/** `exact`: the file bytes equal a registered copy. The text was not analyzed. */
export type Analysis = { verdict: Verdict; candidates: CopyResult[]; exact?: boolean };

type Span = { start: number; end: number };

/** The number of context words that are compared on each side. */
export const contextWords = 6;
// Extra characters around the expected context: page numbers, running heads, and small edits.
const slack = 80;
// A limit for the occurrences of one phrase. A very frequent phrase gives no evidence.
const maxOccurrences = 10000;
const wordChar = /[\p{L}\p{N}\p{M}]/u;

function words(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function anchors(before: string, after: string): { head: string[]; tail: string[] } {
  return { head: words(normalizeText(before)).slice(-contextWords), tail: words(normalizeText(after)).slice(0, contextWords) };
}

/** True when most words of the expected context occur in the window of the suspect text. */
function contextAgrees(expected: readonly string[], window: string): boolean {
  if (expected.length === 0) return true;
  const present = new Set(words(window));
  const found = expected.filter((word) => present.has(word)).length;
  return found >= Math.ceil(expected.length * 0.6);
}

/**
 * All occurrences of a normalized phrase. When the phrase starts or ends with a letter or a digit,
 * the neighbor character in the text must not be a letter or a digit: a part of another word is not a match.
 */
function occurrences(text: string, phrase: string): Span[] {
  const spans: Span[] = [];
  if (phrase === '') return spans;
  const checkStart = wordChar.test(phrase.at(0) ?? '');
  const checkEnd = wordChar.test(Array.from(phrase).at(-1) ?? '');
  for (let at = text.indexOf(phrase); at !== -1 && spans.length < maxOccurrences; at = text.indexOf(phrase, at + 1)) {
    const end = at + phrase.length;
    if (checkStart && at > 0 && wordChar.test(Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? '')) continue;
    if (checkEnd && end < text.length && wordChar.test(String.fromCodePoint(text.codePointAt(end) ?? 32))) continue;
    spans.push({ start: at, end });
  }
  return spans;
}

/** Occurrences of the phrase whose context agrees with the expected words on each side. */
function inContext(text: string, phrase: string, head: readonly string[], tail: readonly string[]): Span[] {
  // Many records share phrases and contexts. The cache keeps one search for each text form, phrase, and context.
  const key = `${phrase}\u0000${head.join(' ')}\u0000${tail.join(' ')}`;
  let cache = searches.get(text);
  if (!cache) {
    cache = new Map();
    searches.set(text, cache);
  }
  const cached = cache.get(key);
  if (cached) return cached;
  const result = search(text, phrase, head, tail);
  cache.set(key, result);
  return result;
}

// Search results for the text forms of the current analysis. `identify` clears it after the analysis.
const searches = new Map<string, Map<string, Span[]>>();

function search(text: string, phrase: string, head: readonly string[], tail: readonly string[]): Span[] {
  const headLength = head.join(' ').length + slack;
  const tailLength = tail.join(' ').length + slack;
  return occurrences(text, phrase).filter(
    (span) => contextAgrees(head, text.slice(Math.max(0, span.start - headLength), span.start)) && contextAgrees(tail, text.slice(span.end, span.end + tailLength))
  );
}

const inside = (inner: Span, outer: Span): boolean => inner.start >= outer.start && inner.end <= outer.end;

/**
 * The known texts of each control point identifier, from all records and all versions: the original texts
 * and the variations. A stable identifier names one fragment, so an edit of the original text does not
 * separate the variations of the versions. The context checks still apply to each text.
 */
type Known = { texts: Map<string, Set<string>>; originals: Map<string, Set<string>> };

/**
 * Compare one record with one form of the suspect text. Each control point needs its own occurrence:
 * the occurrences are in the order of the record and do not overlap, so one physical occurrence
 * confirms at most one control point.
 */
function analyzeRecord(text: string, record: CopyRecord, known: Known): CopyResult {
  const states = record.fingerprint.map((entry) => {
    const own = normalizeText(entry.text);
    const original = normalizeText(entry.original);
    const { head, tail } = anchors(entry.before, entry.after);
    const originals = known.originals.get(entry.id) ?? new Set<string>();
    const others = [...new Set([...(known.texts.get(entry.id) ?? []), ...originals, original])].filter((other) => other !== own && other !== '');
    // An own occurrence inside an occurrence of a longer known text of this point is that other text.
    const longer = others.filter((other) => other.includes(own)).flatMap((other) => inContext(text, other, head, tail));
    const spans = inContext(text, own, head, tail).filter((span) => !longer.some((outer) => inside(span, outer)));
    // Another known text in the context is a conflict. A shorter text inside an own occurrence is not.
    const conflictTexts = others.filter((other) => inContext(text, other, head, tail).some((span) => !spans.some((outer) => inside(span, outer))));
    const conflict: PointResult['found'] = conflictTexts.length > 0 ? (conflictTexts.some((other) => other === original || originals.has(other)) ? 'original' : 'variation') : undefined;
    return { entry, own, original, spans, conflict, elsewhere: occurrences(text, own).length > 0 };
  });
  // The largest set of control points with increasing, non-overlapping occurrences.
  // best[c]: the smallest end position after c matched points, the matched points, and their occurrences.
  let best: { end: number; chosen: number[]; spans: Span[] }[] = [{ end: 0, chosen: [], spans: [] }];
  states.forEach((state, index) => {
    const next = [...best];
    for (let count = best.length - 1; count >= 0; count--) {
      const current = best[count];
      if (!current) continue;
      const span = state.spans.find((item) => item.start >= current.end);
      if (!span) continue;
      const known = next[count + 1];
      if (!known || span.end < known.end) next[count + 1] = { end: span.end, chosen: [...current.chosen, index], spans: [...current.spans, span] };
    }
    best = next;
  });
  const result = best.at(-1) ?? { chosen: [], spans: [] };
  // A matched point is ambiguous when its context agrees at more than one place between the occurrences
  // of the previous and the next matched points. Repeated phrases at different points stay matched when
  // the order separates them.
  const ambiguous = new Set(
    result.chosen.filter((index, position) => {
      const from = result.spans[position - 1]?.end ?? 0;
      const to = result.spans[position + 1]?.start ?? Number.POSITIVE_INFINITY;
      return (states[index]?.spans ?? []).filter((span) => span.start >= from && span.end <= to).length > 1;
    })
  );
  const chosen = new Set(result.chosen);
  const points = states.map((state, index): PointResult => {
    const id = state.entry.id;
    if (state.conflict) return { id, state: 'conflict', found: state.conflict };
    if (ambiguous.has(index)) return { id, state: 'ambiguous' };
    if (chosen.has(index)) return { id, state: 'match' };
    return { id, state: state.elsewhere ? 'weak' : 'missing' };
  });
  const count = (state: PointState): number => points.filter((point) => point.state === state).length;
  return { record, points, matched: count('match'), conflicts: count('conflict'), weak: count('weak'), ambiguous: count('ambiguous'), total: points.length };
}

const better = (a: CopyResult, b: CopyResult): boolean => a.matched > b.matched || (a.matched === b.matched && a.conflicts < b.conflicts);

/**
 * Points of other records that match a variation, not the original text, at a control point that
 * the full candidate does not have. They show that the text also contains another copy. An ambiguous
 * point counts too: its place is not certain, but the variation is in its context.
 */
function competitors(full: CopyResult, results: readonly CopyResult[]): CopyResult[] {
  const ids = new Set(full.record.fingerprint.map((entry) => entry.id));
  return results.filter(
    (result) =>
      result !== full &&
      result.points.some((point, index) => {
        const entry = result.record.fingerprint[index];
        // An ambiguous point is not a match of that copy, but its variation is still in the text.
        return (point.state === 'match' || point.state === 'ambiguous') && entry !== undefined && !ids.has(point.id) && normalizeText(entry.text) !== normalizeText(entry.original);
      })
  );
}

/** Analyze a suspect text against all registered copies. */
export function identify(suspect: string, copies: readonly CopyRecord[]): Analysis {
  const plain = normalizeText(suspect);
  const joined = normalizeDehyphenated(suspect);
  const texts = joined === plain ? [plain] : [plain, joined];
  const known: Known = { texts: new Map(), originals: new Map() };
  const add = (map: Map<string, Set<string>>, id: string, text: string): void => {
    const set = map.get(id) ?? new Set<string>();
    set.add(text);
    map.set(id, set);
  };
  for (const record of copies) {
    for (const entry of record.fingerprint) {
      add(known.texts, entry.id, normalizeText(entry.text));
      add(known.originals, entry.id, normalizeText(entry.original));
    }
  }
  // Each record is compared with one form of the text: the plain form, or the form without line-end
  // hyphens. The forms are not mixed, so one occurrence cannot count twice.
  let results: CopyResult[];
  try {
    results = copies.map((record) => texts.map((text) => analyzeRecord(text, record, known)).reduce((a, b) => (better(b, a) ? b : a)));
  } finally {
    searches.clear();
  }
  // A record with only ambiguous points is still shown: the text has its variations, but not their places.
  const candidates = results
    .filter((result) => result.matched > 0 || (result.ambiguous ?? 0) > 0)
    .sort((a, b) => b.matched - a.matched || a.conflicts - b.conflicts || b.matched / b.total - a.matched / a.total);
  if (candidates.length === 0) return { verdict: 'none', candidates: [] };
  const full = candidates.filter((result) => result.matched === result.total && result.conflicts === 0);
  if (full.length > 1) return { verdict: 'multiple', candidates };
  const [single] = full;
  if (single) {
    const rivals = competitors(single, candidates);
    if (rivals.length === 0) return { verdict: 'unique', candidates };
    // Show the full candidate and the copies with other evidence first.
    const first = [single, ...rivals];
    return { verdict: 'contradictory', candidates: [...first, ...candidates.filter((result) => !first.includes(result))] };
  }
  const [top] = candidates;
  if (!top) return { verdict: 'none', candidates: [] };
  const ties = candidates.filter((result) => result.matched === top.matched && result.conflicts === top.conflicts);
  // Conflicts at the best candidates show signs of different copies or edits. Report them first.
  if (top.conflicts > 0) return { verdict: 'contradictory', candidates };
  if (ties.length > 1) return { verdict: 'multiple', candidates };
  return { verdict: 'partial', candidates };
}

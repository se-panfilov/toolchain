// Compare a suspect text with the registered fingerprints.
// The result is a match between a text and registered copies. It is not a proof of who distributed the text.
import { normalizeDehyphenated, normalizeText } from '@reTrace/normalize';
import type { CopyRecord } from '@reTrace/registry';

/**
 * - `match`: the variation is in the text, and the known context agrees on each side.
 * - `weak`: the variation is in the text, but not in its context. The phrase can occur in another place.
 * - `conflict`: another known text of this control point (the original or another variation) is in the context.
 * - `missing`: no known text of this control point is in its context.
 */
export type PointState = 'match' | 'weak' | 'conflict' | 'missing';

export type PointResult = { id: string; state: PointState; found?: 'original' | 'variation' };

export type CopyResult = { record: CopyRecord; points: PointResult[]; matched: number; conflicts: number; weak: number; total: number };

export type Verdict = 'unique' | 'partial' | 'multiple' | 'contradictory' | 'none';

export type Analysis = { verdict: Verdict; candidates: CopyResult[] };

type Haystack = readonly string[];

type Place = 'context' | 'elsewhere' | 'absent';

function anchors(before: string, after: string): { head: string[]; tail: string[] } {
  return { head: words(normalizeText(before)).slice(-contextWords), tail: words(normalizeText(after)).slice(0, contextWords) };
}

/** The number of context words that are compared on each side. */
export const contextWords = 6;
// Extra characters around the expected context: page numbers, running heads, and small edits.
const slack = 80;

function words(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** True when most words of the expected context occur in the window of the suspect text. */
function contextAgrees(expected: readonly string[], window: string): boolean {
  if (expected.length === 0) return true;
  const present = new Set(words(window));
  const found = expected.filter((word) => present.has(word)).length;
  return found >= Math.ceil(expected.length * 0.6);
}

/**
 * Find a normalized phrase in the text and check its context. The context agrees when most of its
 * nearest words occur close to the phrase. An empty context side is not checked.
 */
function locate(texts: Haystack, phrase: string, head: readonly string[], tail: readonly string[]): Place {
  if (phrase === '') return 'absent';
  const headLength = head.join(' ').length + slack;
  const tailLength = tail.join(' ').length + slack;
  let found = false;
  for (const text of texts) {
    for (let at = text.indexOf(phrase); at !== -1; at = text.indexOf(phrase, at + 1)) {
      found = true;
      const end = at + phrase.length;
      if (contextAgrees(head, text.slice(Math.max(0, at - headLength), at)) && contextAgrees(tail, text.slice(end, end + tailLength))) return 'context';
    }
  }
  return found ? 'elsewhere' : 'absent';
}

/** Analyze a suspect text against all registered copies. */
export function identify(suspect: string, copies: readonly CopyRecord[]): Analysis {
  const plain = normalizeText(suspect);
  const joined = normalizeDehyphenated(suspect);
  const texts: Haystack = joined === plain ? [plain] : [plain, joined];
  // Known texts of each control point. The original text is part of the key, so a reused identifier
  // for another fragment does not mix the texts of two different fragments.
  const known = new Map<string, Set<string>>();
  for (const record of copies) {
    for (const entry of record.fingerprint) {
      const key = `${entry.id}\u0000${normalizeText(entry.original)}`;
      const set = known.get(key) ?? new Set<string>();
      set.add(normalizeText(entry.text));
      known.set(key, set);
    }
  }
  const results = copies.map((record): CopyResult => {
    const points = record.fingerprint.map((entry): PointResult => {
      const own = normalizeText(entry.text);
      const original = normalizeText(entry.original);
      const { head, tail } = anchors(entry.before, entry.after);
      const place = locate(texts, own, head, tail);
      // Other known texts of this control point in the same context. A text inside the own text does not count
      // when the own text is there. An own text inside a longer known text is a conflict, not a match.
      const others = [...(known.get(`${entry.id}\u0000${original}`) ?? [])].filter((text) => text !== own);
      const candidates = original === own ? others : [...others.filter((text) => text !== original), original];
      const present = candidates.filter((text) => locate(texts, text, head, tail) === 'context' && !(place === 'context' && own.includes(text)));
      if (present.length) return { id: entry.id, state: 'conflict', found: present.includes(original) ? 'original' : 'variation' };
      if (place === 'context') return { id: entry.id, state: 'match' };
      if (place === 'elsewhere') return { id: entry.id, state: 'weak' };
      return { id: entry.id, state: 'missing' };
    });
    const count = (state: PointState): number => points.filter((point) => point.state === state).length;
    return { record, points, matched: count('match'), conflicts: count('conflict'), weak: count('weak'), total: points.length };
  });
  const candidates = results.filter((result) => result.matched > 0).sort((a, b) => b.matched - a.matched || a.conflicts - b.conflicts || b.matched / b.total - a.matched / a.total);
  if (candidates.length === 0) return { verdict: 'none', candidates: [] };
  const full = candidates.filter((result) => result.matched === result.total && result.conflicts === 0);
  if (full.length === 1) return { verdict: 'unique', candidates };
  if (full.length > 1) return { verdict: 'multiple', candidates };
  const [top] = candidates;
  if (!top) return { verdict: 'none', candidates: [] };
  const ties = candidates.filter((result) => result.matched === top.matched && result.conflicts === top.conflicts);
  // Conflicts at the best candidates show signs of different copies or edits. Report them first.
  if (top.conflicts > 0) return { verdict: 'contradictory', candidates };
  if (ties.length > 1) return { verdict: 'multiple', candidates };
  return { verdict: 'partial', candidates };
}

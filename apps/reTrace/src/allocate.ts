// Count and select fingerprints.
//
// A fingerprint gives one text to each control point. Two fingerprints conflict when they have at least
// one control point identifier in common and the same normalized text at each common control point.
// A new fingerprint must not conflict with a registered fingerprint or with the reserved fingerprint
// (all original texts). This rule also covers control points that were added or removed later:
// a new copy must differ from each earlier copy at a control point that both copies have.
//
// The code does not make or keep the list of all combinations. A conflict set is a "cylinder": a set of
// combinations with fixed options at some control points and any option at the others. The size of a
// union of cylinders is counted by a recursive division over the control points.
import { randomBytes } from 'node:crypto';

/** One available text of a control point. */
export type Option = { original: boolean; text: string; normalized: string };

/** The current control points in manuscript order, each with its available options. */
export type Space = { ids: readonly string[]; options: readonly (readonly Option[])[] };

/** A fingerprint in comparison form: control point identifier → normalized text. */
export type Fingerprint = ReadonlyMap<string, string>;

/** A combination: one option index for each control point of the space. */
export type Combination = readonly number[];

// A cylinder: an option index for each control point, or -1 for any option.
type Cylinder = Int32Array;

// The largest number of different counting subproblems. It keeps the time of one operation bounded.
const stepLimit = 2_000_000;

/** The number of all combinations of a space. */
export function totalCombinations(space: Space): bigint {
  return space.options.reduce((product, options) => product * BigInt(options.length), 1n);
}

/** The combination with the original text at each control point, or undefined when a control point has no original option. */
export function reservedCombination(space: Space): Combination | undefined {
  const combination = space.options.map((options) => options.findIndex((option) => option.original));
  return combination.every((index) => index >= 0) ? combination : undefined;
}

/**
 * Make the conflict cylinder of a fingerprint. Return undefined when no combination of the space
 * can conflict with it: no common control point, or a text that the space does not offer.
 */
function cylinderOf(space: Space, fingerprint: Fingerprint): Cylinder | undefined {
  const cylinder = new Int32Array(space.ids.length).fill(-1);
  let shared = 0;
  for (let level = 0; level < space.ids.length; level++) {
    const text = fingerprint.get(space.ids[level] ?? '');
    if (text === undefined) continue;
    shared++;
    const index = (space.options[level] ?? []).findIndex((option) => option.normalized === text);
    if (index === -1) return undefined;
    cylinder[level] = index;
  }
  return shared === 0 ? undefined : cylinder;
}

function uniqueCylinders(cylinders: Iterable<Cylinder>): Cylinder[] {
  const unique = new Map<string, Cylinder>();
  for (const cylinder of cylinders) unique.set(cylinder.join(','), cylinder);
  return [...unique.values()];
}

/** Holds the space sizes and counts unions of cylinders. */
class Counter {
  private readonly sizes: readonly number[];
  private readonly tails: readonly bigint[];
  private readonly memo = new Map<string, bigint>();
  private readonly ids = new WeakMap<Cylinder, number>();
  private nextId = 0;
  private steps = 0;
  constructor(space: Space) {
    this.sizes = space.options.map((options) => options.length);
    // tails[level] is the number of combinations of the control points from `level` to the end.
    const tails: bigint[] = new Array<bigint>(this.sizes.length + 1).fill(1n);
    for (let level = this.sizes.length - 1; level >= 0; level--) tails[level] = (tails[level + 1] ?? 1n) * BigInt(this.sizes[level] ?? 0);
    this.tails = tails;
  }

  tail(level: number): bigint {
    return this.tails[level] ?? 1n;
  }

  private idOf(cylinder: Cylinder): number {
    let id = this.ids.get(cylinder);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(cylinder, id);
    }
    return id;
  }

  /** The number of combinations of the control points from `level` that are in at least one cylinder. */
  union(cylinders: readonly Cylinder[], level: number): bigint {
    if (cylinders.length === 0) return 0n;
    if (level >= this.sizes.length) return 1n;
    // Equal subproblems repeat when many fingerprints have free control points. The result depends only on the set and the level.
    const key = `${level}:${cylinders
      .map((cylinder) => this.idOf(cylinder))
      .sort((a, b) => a - b)
      .join(',')}`;
    const known = this.memo.get(key);
    if (known !== undefined) return known;
    if (++this.steps > stepLimit) throw new Error('Реестр слишком сложен для подсчёта сочетаний: много записей с разными наборами КТ. Проверьте реестр.');
    const count = this.unionUncached(cylinders, level);
    this.memo.set(key, count);
    return count;
  }

  private unionUncached(cylinders: readonly Cylinder[], level: number): bigint {
    const free: Cylinder[] = [];
    const fixed = new Map<number, Cylinder[]>();
    for (const cylinder of cylinders) {
      // A cylinder without fixed options from this level covers all combinations.
      let open = true;
      for (let next = level; next < cylinder.length; next++) {
        if ((cylinder[next] ?? -1) !== -1) {
          open = false;
          break;
        }
      }
      if (open) return this.tail(level);
      const value = cylinder[level] ?? -1;
      if (value === -1) free.push(cylinder);
      else {
        const list = fixed.get(value);
        if (list) list.push(cylinder);
        else fixed.set(value, [cylinder]);
      }
    }
    let count = 0n;
    for (const list of fixed.values()) count += this.union(list.concat(free), level + 1);
    const unmentioned = (this.sizes[level] ?? 0) - fixed.size;
    if (unmentioned > 0 && free.length > 0) count += BigInt(unmentioned) * this.union(free, level + 1);
    return count;
  }
}

function covers(cylinder: Cylinder, combination: Combination): boolean {
  for (let level = 0; level < cylinder.length; level++) {
    const value = cylinder[level] ?? -1;
    if (value !== -1 && value !== combination[level]) return false;
  }
  return true;
}

/** The capacity of a space with the registered fingerprints. */
export type Capacity = {
  /** All combinations of the current space. */
  total: bigint;
  /** 1 when the all-original combination exists, otherwise 0. */
  reserved: bigint;
  /** Registered fingerprints that are complete combinations of the current space (without repeats). */
  used: bigint;
  /** Combinations that conflict with registered fingerprints. This number includes `used`. */
  blocked: bigint;
  /** Combinations that are available for new copies. */
  remaining: bigint;
};

/** Prepared data for counting and selection. */
export class Allocator {
  readonly space: Space;
  private readonly counter: Counter;
  private readonly cylinders: Cylinder[];
  private readonly historyCylinders: Cylinder[];
  private readonly references: Fingerprint[];
  private readonly reserved: Combination | undefined;

  constructor(space: Space, registered: readonly Fingerprint[]) {
    if (space.ids.length === 0) throw new Error('Нет контрольных точек.');
    if (space.options.some((options) => options.length === 0)) throw new Error('У каждой КТ должна быть хотя бы одна вариация.');
    this.space = space;
    this.counter = new Counter(space);
    this.historyCylinders = uniqueCylinders(registered.flatMap((fingerprint) => cylinderOf(space, fingerprint) ?? []));
    this.reserved = reservedCombination(space);
    const reservedCylinder = this.reserved ? Int32Array.from(this.reserved) : undefined;
    this.cylinders = uniqueCylinders(reservedCylinder ? [...this.historyCylinders, reservedCylinder] : this.historyCylinders);
    // The reserved combination is also a reference for the distance: a copy must differ from the original text too.
    const original = this.reserved ? [this.fingerprintOf(this.reserved)] : [];
    this.references = [...registered, ...original];
  }

  capacity(): Capacity {
    const total = this.counter.tail(0);
    const blocked = this.counter.union(this.historyCylinders, 0);
    const unavailable = this.counter.union(this.cylinders, 0);
    const used = BigInt(this.historyCylinders.filter((cylinder) => !cylinder.includes(-1)).length);
    return { total, reserved: this.reserved ? 1n : 0n, used, blocked, remaining: total - unavailable };
  }

  /** True when the combination does not conflict with a registered fingerprint or the reserved combination. */
  isFree(combination: Combination): boolean {
    return !this.cylinders.some((cylinder) => covers(cylinder, combination));
  }

  fingerprintOf(combination: Combination): Fingerprint {
    return new Map(this.space.ids.map((id, level) => [id, this.space.options[level]?.[combination[level] ?? -1]?.normalized ?? '']));
  }

  /**
   * The distance score of a combination: the smallest number of different common control points to a
   * reference fingerprint, and the number of references at that distance. References without common
   * control points are ignored.
   */
  score(combination: Combination): { distance: number; closest: number } {
    const candidate = this.fingerprintOf(combination);
    let distance = Number.POSITIVE_INFINITY;
    let closest = 0;
    for (const reference of this.references) {
      let shared = 0;
      let different = 0;
      for (const [id, text] of candidate) {
        const other = reference.get(id);
        if (other === undefined) continue;
        shared++;
        if (other !== text) different++;
      }
      if (shared === 0) continue;
      if (different < distance) {
        distance = different;
        closest = 1;
      } else if (different === distance) closest++;
    }
    return { distance: Number.isFinite(distance) ? distance : this.space.ids.length, closest };
  }

  /**
   * Select a free combination. Prefer the largest distance to the registered fingerprints.
   * Small spaces are examined completely, one combination at a time. Large spaces use random samples
   * from the free combinations. Return undefined when no free combination exists.
   */
  select(exhaustiveLimit = 4096n, samples = 64): Combination | undefined {
    const free = this.capacity().remaining;
    if (free <= 0n) return undefined;
    let best: Combination | undefined;
    let bestScore = { distance: -1, closest: 0 };
    let ties = 0;
    const consider = (combination: Combination): void => {
      const score = this.score(combination);
      const better = score.distance > bestScore.distance || (score.distance === bestScore.distance && score.closest < bestScore.closest);
      const equal = score.distance === bestScore.distance && score.closest === bestScore.closest;
      if (better) {
        best = combination;
        bestScore = score;
        ties = 1;
      } else if (equal) {
        // Reservoir sampling gives each equal candidate the same probability.
        ties++;
        if (randomBelow(BigInt(ties)) === 0n) best = combination;
      }
    };
    if (this.counter.tail(0) <= exhaustiveLimit) {
      const sizes = this.space.options.map((options) => options.length);
      const combination = new Array<number>(sizes.length).fill(0);
      for (;;) {
        if (this.isFree(combination)) consider([...combination]);
        let level = sizes.length - 1;
        while (level >= 0 && (combination[level] ?? 0) + 1 >= (sizes[level] ?? 0)) combination[level--] = 0;
        if (level < 0) break;
        combination[level] = (combination[level] ?? 0) + 1;
      }
    } else {
      for (let i = 0; i < samples; i++) consider(this.unrank(randomBelow(free)));
    }
    return best;
  }

  /** The free combination with the given index, in the order of the option indexes. */
  unrank(index: bigint): Combination {
    const combination: number[] = [];
    let compatible = this.cylinders;
    let rest = index;
    for (let level = 0; level < this.space.ids.length; level++) {
      const size = this.space.options[level]?.length ?? 0;
      let chosen = -1;
      for (let option = 0; option < size; option++) {
        const next = compatible.filter((cylinder) => (cylinder[level] ?? -1) === -1 || cylinder[level] === option);
        const freeHere = this.counter.tail(level + 1) - this.counter.union(next, level + 1);
        if (rest < freeHere) {
          chosen = option;
          compatible = next;
          break;
        }
        rest -= freeHere;
      }
      if (chosen === -1) throw new Error('Внутренняя ошибка выбора сочетания.');
      combination.push(chosen);
    }
    return combination;
  }
}

/** A uniform random integer in [0, limit). */
export function randomBelow(limit: bigint): bigint {
  if (limit <= 0n) throw new Error('Некорректная граница.');
  const bytes = Math.ceil(limit.toString(16).length / 2) + 8;
  // Rejection sampling removes the modulo bias.
  const range = 1n << BigInt(bytes * 8);
  const ceiling = range - (range % limit);
  for (;;) {
    const value = BigInt(`0x${randomBytes(bytes).toString('hex')}`);
    if (value < ceiling) return value % limit;
  }
}

/** Two fingerprints conflict when they have a common control point and the same text at each one. */
export function conflicts(a: Fingerprint, b: Fingerprint): boolean {
  let shared = 0;
  for (const [id, text] of a) {
    const other = b.get(id);
    if (other === undefined) continue;
    shared++;
    if (other !== text) return false;
  }
  return shared > 0;
}

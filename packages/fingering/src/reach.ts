import type { Finger, Hand, Note } from '@openpiano/score'

// Distances are in white keys (1 WK = 23.5 mm). Black keys sit slightly offset inside each group.
const inset = 1.5 / 23.5
const centers = [0, 0.5 - inset, 1, 1.5 + inset, 2, 3, 3.5 - inset, 4, 4.5, 5, 5.5 + inset, 6]
export const x = Array.from(
  { length: 128 },
  (_, pitch) => Math.floor(pitch / 12) * 7 + centers[pitch % 12],
)
export const black = x.map((center) => !Number.isInteger(center))
export const side = (hand: Hand) => (hand === 'right' ? 1 : -1)
export const square = (n: number) => n * n

export type FingerPair =
  '1-2' | '1-3' | '1-4' | '1-5' | '2-3' | '2-4' | '2-5' | '3-4' | '3-5' | '4-5'

/** Span limits for one ordered finger pair (f < g) in white-key widths.
 *  Positive = higher finger plays further toward the little-finger side.
 *  Negative = a thumb pass (in sequential transitions only). */
export interface SpanTiers {
  minPrac: number
  minComf: number
  minRel: number
  maxRel: number
  maxComf: number
  maxPrac: number
}

export interface PairLimits {
  /** Signed limits for consecutive notes (allows thumb-under / finger-over passes). */
  sequential: SpanTiers
  /** Strict pitch-ordered limits for simultaneous / overlapping notes in one hand. */
  simultaneous: SpanTiers
}

export interface HandProfile {
  /** Active 1-5 span, flat surface, outer tip to outer tip, in mm.
   *  Presets: rig (197, matches 3D hand skeleton reach), small (201, female mean),
   *  standard (210, Parncutt 8.75 WK), large (226, male mean), soloist (241, acclaimed mean). */
  spanMm: number
  whiteKeyMm: number
  maxSpanWk: number
  pairs: Record<FingerPair, PairLimits>
}

/** Biomechanical move & timing thresholds from Furuya 2015, Goebl & Palmer 2013, and Bangert 2014. */
export interface MoveModel {
  /** Hard ceiling: d - handSpan <= hardK * t^2. */
  hardK: number
  /** No soft leap penalty while d - handSpan <= softK * t^2. */
  softK: number
  /** Same finger minimum comfortable onset gap (140 ms, absolute floor 125 ms -> ~7-8 Hz). */
  sameFingerMinSec: number
  sameFingerFloorSec: number
  /** Different fingers on one hand onset gap (85 ms target, absolute floor 62 ms -> ~11.7-16 Hz). */
  nextFingerMinSec: number
  nextFingerFloorSec: number
}

export const DEFAULT_MOVE_MODEL: MoveModel = {
  hardK: 800,
  softK: 250,
  sameFingerMinSec: 0.14,
  sameFingerFloorSec: 0.125,
  nextFingerMinSec: 0.085,
  nextFingerFloorSec: 0.062,
}

export const HAND_PRESETS = {
  rig: 197,
  small: 201,
  standard: 210,
  large: 226,
  soloist: 241,
} as const

// Resting fingertip intervals in white keys (f < g).
const rest = [
  [],
  [0, 0, 2.25, 3.2, 4.25, 5.15],
  [0, 0, 0, 1, 2, 3.1],
  [0, 0, 0, 0, 1, 2],
  [0, 0, 0, 0, 0, 1.05],
]

// Simultaneous minimum spans in white keys (pitch order must match finger order in chords).
const simultaneousMin = [
  [],
  [0, 0, 0.4, 0.4, 1.42, 2.1],
  [0, 0, 0, 0.4, 0.85, 1.42],
  [0, 0, 0, 0, 0.4, 0.85],
  [0, 0, 0, 0, 0, 0.4],
]

// Balliauw medium signed sequential minima for thumb passes (in WK).
const sequentialMin = [
  [],
  [0, 0, -4.0, -3.5, -2.5, -1.0],
  [0, 0, 0, 0.4, 0.85, 1.42],
  [0, 0, 0, 0, 0.4, 0.85],
  [0, 0, 0, 0, 0, 0.4],
]

// Parncutt/Balliauw relaxed & practical spans scaled by hand size (Boyle/PASK calibration).
export function createHandProfile(
  spanMm: number = HAND_PRESETS.rig,
  whiteKeyMm = 23.5,
): HandProfile {
  const max15 = Math.max(7.2, (spanMm - 5) / whiteKeyMm)
  // Fixed non-thumb maxima (Balliauw tables show non-thumb pairs stay nearly constant with hand size).
  const maxByPair: Record<FingerPair, number> = {
    '1-2': max15 * 0.62,
    '1-3': max15 * 0.8,
    '1-4': max15 * 0.9,
    '1-5': max15,
    '2-3': 3.0,
    '2-4': 4.0,
    '2-5': 6.0,
    '3-4': 2.12,
    '3-5': 4.0,
    '4-5': 3.0,
  }
  const pairs = {} as Record<FingerPair, PairLimits>
  for (let f = 1 as Finger; f <= 4; f = (f + 1) as Finger) {
    for (let g = (f + 1) as Finger; g <= 5; g = (g + 1) as Finger) {
      const key = `${f}-${g}` as FingerPair
      const maxPrac = maxByPair[key]
      const maxComf = Math.max(rest[f][g], maxPrac - 1.17)
      const maxRel =
        f === 1 ? Math.max(rest[f][g], maxPrac - 2.0) : Math.min(maxComf, 1.17 * (g - f))
      const minRel = f === 1 ? Math.max(0.58, rest[f][g] - 1.17) : 0.58 * (g - f)
      const seqMinPrac = sequentialMin[f][g]
      const seqMinComf = f === 1 ? seqMinPrac + 1.17 : simultaneousMin[f][g]
      pairs[key] = {
        simultaneous: {
          minPrac: simultaneousMin[f][g],
          minComf: simultaneousMin[f][g],
          minRel,
          maxRel,
          maxComf,
          maxPrac,
        },
        sequential: {
          minPrac: seqMinPrac,
          minComf: seqMinComf,
          minRel,
          maxRel,
          maxComf,
          maxPrac,
        },
      }
    }
  }
  return { spanMm, whiteKeyMm, maxSpanWk: max15, pairs }
}

export const defaultHand = createHandProfile(HAND_PRESETS.rig)

/** Maximum simultaneous 1-5 reach of the default hand profile in white keys (~8.17 WK, matching rig.json). */
export const handSpan = defaultHand.maxSpanWk

/** After this time in seconds, a hand can reach across the keyboard without hard ceiling violation. */
export const settled = 0.25

/** True if one hand can physically cover two keys `distance` WK apart in `dt` seconds. */
export function inTime(
  distance: number,
  dt: number,
  model: MoveModel = DEFAULT_MOVE_MODEL,
): boolean {
  return distance - handSpan <= model.hardK * dt * dt
}

/** Soft leap cost rising smoothly between `softK` (250 WK/s^2) and `hardK` (800 WK/s^2). */
export function moveEffort(
  distance: number,
  dt: number,
  model: MoveModel = DEFAULT_MOVE_MODEL,
): number {
  const excess = distance - handSpan
  if (excess <= 0 || dt >= settled) return 0
  const t2 = Math.max(1e-5, dt * dt)
  const k = excess / t2
  if (k <= model.softK) return 0
  const frac = Math.min(1, (k - model.softK) / (model.hardK - model.softK))
  return 6.0 * frac * frac
}

/** Check whether two fingers can simultaneously hold keys `distance` WK apart (signed from f to g). */
export function canHold(
  f: Finger,
  g: Finger,
  distance: number,
  profile: HandProfile = defaultHand,
): boolean {
  if (f === g) return false
  const lo = f < g ? f : g
  const hi = f < g ? g : f
  const d = f < g ? distance : -distance
  const lim = profile.pairs[`${lo}-${hi}` as FingerPair].simultaneous
  return d >= lim.minPrac && d <= lim.maxPrac
}

/** Check whether two fingers can play consecutive notes `distance` WK apart (allows signed thumb passes). */
export function canStep(
  f: Finger,
  g: Finger,
  distance: number,
  profile: HandProfile = defaultHand,
): boolean {
  if (f === g) return true
  const lo = f < g ? f : g
  const hi = f < g ? g : f
  const d = f < g ? distance : -distance
  const lim = profile.pairs[`${lo}-${hi}` as FingerPair].sequential
  return d >= lim.minPrac && d <= lim.maxPrac
}

/** Score a pair with increasing finger numbers (f < g) using Parncutt/Balliauw comfortable & relaxed tiers. */
export function strain(
  f: Finger,
  g: Finger,
  distance: number,
  profile: HandProfile = defaultHand,
): number {
  const lim = profile.pairs[`${f}-${g}` as FingerPair].simultaneous
  const delta = distance - rest[f][g]
  let cost: number
  if (f === 1) {
    const extra = Math.max(0, delta - 0.8)
    cost = 0.09 * delta * delta + 0.29 * extra * extra
  } else {
    const effort = delta < 0 ? 0.85 : f === 3 && g === 4 ? 2.65 : 1.45
    cost = effort * delta * delta
  }
  // Parncutt Rule 1 (Stretch): extra penalty beyond MaxComf, plus mild soft stretch cost on wide 4-5 splits (> 2.15 WK).
  if (f === 4 && g === 5 && distance > 2.15) {
    cost += 2.2 * (distance - 2.15)
  }
  if (distance > lim.maxComf) {
    cost += 1.6 * (distance - lim.maxComf)
  }
  return cost
}

const grips: Finger[][][] = Array.from({ length: 6 }, () => [])
for (let mask = 0; mask < 32; mask++) {
  const fingers = ([1, 2, 3, 4, 5] as Finger[]).filter((f) => mask & (1 << (f - 1)))
  grips[fingers.length].push(fingers)
}

// The notes go from low to high pitch. The fingers go from thumb to little finger.
export function fits(
  notes: readonly Note[],
  hand: Hand,
  grip: readonly Finger[],
  profile: HandProfile = defaultHand,
): boolean {
  const step = side(hand)
  const start = step === 1 ? 0 : notes.length - 1
  for (let j = 1; j < notes.length; j++) {
    const high = x[notes[start + j * step].pitch]
    for (let i = 0; i < j; i++) {
      const distance = step * (high - x[notes[start + i * step].pitch])
      if (!canHold(grip[i], grip[j], distance, profile)) return false
    }
  }
  return true
}

/**
 * Balliauw soft-stretch fallback penalty (+10 per 0.5 WK beyond MaxPrac / below MinPrac).
 * Returns 0 when inside practical limits, or Infinity if pitch order is violated.
 */
function softStretchPenalty(
  notes: readonly Note[],
  hand: Hand,
  grip: readonly Finger[],
  profile: HandProfile = defaultHand,
): number {
  const step = side(hand)
  const start = step === 1 ? 0 : notes.length - 1
  let penalty = 0
  for (let j = 1; j < notes.length; j++) {
    const high = x[notes[start + j * step].pitch]
    for (let i = 0; i < j; i++) {
      const d = step * (high - x[notes[start + i * step].pitch])
      if (d <= 0) return Infinity // Never cross fingers inside a simultaneous chord.
      const lim = profile.pairs[`${grip[i]}-${grip[j]}` as FingerPair].simultaneous
      if (d > lim.maxPrac)
        penalty += 20 * (d - lim.maxPrac) // +10 per 0.5 WK
      else if (d < lim.minPrac) penalty += 20 * (lim.minPrac - d)
    }
  }
  return penalty
}

export function canPlay(
  notes: readonly Note[],
  hand: Hand,
  profile: HandProfile = defaultHand,
): boolean {
  if (notes.length > 5) return false
  return grips[notes.length].some((grip) => fits(notes, hand, grip, profile))
}

export function choices(
  notes: readonly Note[],
  hand: Hand,
  profile: HandProfile = defaultHand,
): Finger[][] {
  const options = grips[notes.length].filter((grip) => fits(notes, hand, grip, profile))
  return hand === 'right' ? options : options.map((grip) => [...grip].reverse())
}

/** Return strict grips if any fit; otherwise return the best pitch-ordered soft-stretch fallback grips. */
export function choicesWithFallback(
  notes: readonly Note[],
  hand: Hand,
  profile: HandProfile = defaultHand,
): { grip: Finger[]; stretchPenalty: number }[] {
  const strict = choices(notes, hand, profile)
  if (strict.length) return strict.map((grip) => ({ grip, stretchPenalty: 0 }))
  if (notes.length > 5) return []
  const scored = grips[notes.length]
    .map((grip) => ({
      grip: hand === 'right' ? grip : [...grip].reverse(),
      stretchPenalty: softStretchPenalty(notes, hand, grip, profile),
    }))
    .filter((item) => Number.isFinite(item.stretchPenalty))
    .sort((a, b) => a.stretchPenalty - b.stretchPenalty)
  return scored.slice(0, 4)
}

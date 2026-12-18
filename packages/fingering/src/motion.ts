import type { Pose, Touch } from './pose'
import { compatible, spanEffort } from './pose'
import { canStep, DEFAULT_MOVE_MODEL, square } from './reach'

// A rest makes a change of position less costly (Nakamura error analysis: phrase-break discount).
function connection(a: Touch, b: Touch): number {
  return Math.max(0.04, Math.min(1, (0.42 - (b.note.time - a.end)) * 3.4))
}

function repetition(a: Touch, b: Touch): number {
  const dt = b.note.time - a.note.time
  const { sameFingerMinSec, sameFingerFloorSec } = DEFAULT_MOVE_MODEL
  // Furuya 2015: single-finger repetition ceiling ~7-8 Hz (140 ms comfortable, 125 ms floor).
  const fast = Math.max(0, Math.min(1, (0.17 - dt) / 0.06))
  if (a.finger === b.finger) {
    let cost = 1.4 * fast
    if (dt < sameFingerMinSec) cost += 2.2 * ((sameFingerMinSec - dt) / sameFingerMinSec)
    if (dt < sameFingerFloorSec) cost += 4.0
    // Chopin / Labuschagne: accented slow repeats may reuse one strong finger cleanly.
    if (dt >= sameFingerMinSec && b.note.velocity > 0.72 && a.finger <= 3) cost -= 0.12
    return Math.max(0, cost)
  }
  const diff = Math.abs(a.finger - b.finger)
  return 0.72 * (1 - fast) + 0.17 * (diff - 1)
}

function melody(a: Touch, b: Touch): number {
  if (a.at === b.at) return repetition(a, b)
  const dt = Math.max(0.001, b.note.time - a.note.time)
  const delta = b.at - a.at
  const distance = Math.abs(delta)
  const fingers = Math.abs(a.finger - b.finger)
  const linked = connection(a, b)
  // Scale position-change and thumb-pass cost slightly upward above 8 notes/sec (Parncutt et al.).
  const speedScale = dt < 0.125 ? 1 + Math.min(0.65, (0.125 - dt) * 6) : 1
  const lift = (2.8 * linked + (distance < 3 ? 0.5 : 0.1)) * speedScale

  // Parncutt Rule 8 (3->4 asymmetry) and Rule 9 (3-white next to 4-black).
  let agilityCost = 0
  if (a.finger === 3 && b.finger === 4) agilityCost += 0.14 * linked
  if (
    ((a.finger === 3 && !a.dark && b.finger === 4 && b.dark) ||
      (a.finger === 4 && a.dark && b.finger === 3 && !b.dark)) &&
    distance < 2.2
  ) {
    agilityCost += 0.22 * linked
  }

  // Same finger hopping to a different pitch: enforce Furuya 140 ms / 125 ms biomechanical floor.
  if (a.finger === b.finger) {
    let hopPenalty = 0
    if (dt < DEFAULT_MOVE_MODEL.sameFingerMinSec) {
      hopPenalty +=
        3.5 * ((DEFAULT_MOVE_MODEL.sameFingerMinSec - dt) / DEFAULT_MOVE_MODEL.sameFingerMinSec)
    }
    if (dt < DEFAULT_MOVE_MODEL.sameFingerFloorSec) hopPenalty += 6.0
    return lift + hopPenalty
  }

  if (compatible(a, b)) {
    const compressed = Math.max(0, fingers - Math.ceil(distance))
    const effort = 0.57 * spanEffort(a, b) + 0.45 * compressed
    return Math.min(lift, effort + 0.08 * Math.abs(fingers - distance)) + agilityCost
  }

  // Signed thumb pass (Parncutt Rule 12 + Balliauw signed sequential minima).
  if ((b.finger - a.finger) * delta < 0 && (a.finger === 1 || b.finger === 1)) {
    const thumb = a.finger === 1 ? a : b
    const pivot = a.finger === 1 ? b : a
    const fee = [0, 0, 0.3, 0, 0.17, 1.8][pivot.finger]
    const reach = 0.64 * square(Math.max(0, distance - 1))
    // Parncutt Rule 12: black non-thumb -> white thumb easiest; same level +0.25; white -> black thumb +3.1.
    const sameLevel = thumb.dark === pivot.dark ? 0.25 : 0
    const colorCost = (pivot.dark && !thumb.dark ? -0.18 : 0) + sameLevel
    const cost = (0.61 + fee + reach + colorCost) * speedScale
    const pivotCost = pivot.finger === 5 ? 4.5 : pivot.finger === 4 ? 1.08 : 0
    const jump = Math.min(1.8, square(Math.max(0, distance - 1.5)) * 0.35)
    // Extra penalty if the pass exceeds Balliauw's signed sequential thumb-pass limit.
    const outsidePass = canStep(a.finger, b.finger, delta) ? 0 : 2.5 * linked
    return Math.min(lift, cost) + ((thumb.dark ? 3.1 : 0) + pivotCost + jump) * linked + outsidePass
  }

  // Non-thumb crossing breaks natural hand anatomy; strongly prefer position shifts or thumb passes.
  // Also discourage rapid wide 4-5 splits (> 2.15 WK) when stronger fingers or a shift can take the note.
  const crossed = (b.finger - a.finger) * delta < 0
  const crossCost = crossed ? (a.finger === 5 || b.finger === 5 ? 12.0 : 6.5) + 3.5 * linked : 0
  const pair45 = (a.finger === 4 && b.finger === 5) || (a.finger === 5 && b.finger === 4)
  const overStretch = pair45 ? 5.2 * Math.max(0, distance - 2.15) * linked : 0
  return lift + agilityCost + crossCost + overStretch
}

function nearest(key: Touch, keys: Touch[]): Touch {
  let best = keys[0]
  for (let i = 1; i < keys.length; i++) {
    if (Math.abs(keys[i].at - key.at) < Math.abs(best.at - key.at)) best = keys[i]
  }
  return best
}

function chordCrossPenalty(a: Pose, b: Pose): number {
  let pen = 0
  for (const ka of a.keys) {
    if (ka.finger === 1) continue
    for (const kb of b.keys) {
      if (kb.finger === 1 || ka.finger === kb.finger) continue
      // Only penalize non-thumb finger crossings across chords when keys still overlap or connect tightly legato.
      if (kb.note.time - ka.end >= 0.045) continue
      const delta = kb.at - ka.at
      if ((kb.finger - ka.finger) * delta < -0.05) {
        const linked = connection(ka, kb)
        if (linked > 0.2) {
          pen += (ka.finger === 5 || kb.finger === 5 ? 12.0 : 6.0) * linked
        }
      }
    }
  }
  return pen
}

function chordMotion(a: Pose, b: Pose): number {
  const crossPen = chordCrossPenalty(a, b)
  // Use the nearest chord tone to connect a single note in either direction,
  // while still blocking rapid same-finger teleports across wide intervals.
  if (a.keys.length === 1) {
    const source = a.keys[0]
    const to = nearest(source, b.keys)
    const same = b.keys.find((key) => key.finger === source.finger)
    const reuse =
      same && same !== to && b.time - a.time < 0.16 && Math.abs(same.at - source.at) >= 1.5
        ? melody(source, same)
        : 0
    return Math.max(melody(source, to), reuse) + crossPen
  }
  if (b.keys.length === 1) {
    const target = b.keys[0]
    const from = nearest(target, a.keys)
    const same = a.keys.find((key) => key.finger === target.finger)
    const reuse =
      same && same !== from && b.time - a.time < 0.16 && Math.abs(same.at - target.at) >= 1.5
        ? melody(same, target)
        : 0
    // Leave the thumb free for the next white key when the notes connect.
    const thumb =
      target.finger === 1 && !target.dark && a.keys.find((key) => key.finger === 1 && key.dark)
    const travel =
      thumb && thumb !== from
        ? 2.3 * connection(thumb, target) * Math.min(1, Math.abs(thumb.at - target.at) / 3)
        : 0
    return Math.max(melody(from, target), reuse) + travel + crossPen
  }
  // Balliauw Rule 15: prefer keeping the same fingers on an exact repeated chord.
  let score = 0
  for (const key of b.keys) {
    const before = nearest(key, a.keys)
    if (before.at === key.at) {
      if (before.finger !== key.finger) score += 1.28
    } else if (before.finger === key.finger) {
      score += 0.34
    }
  }
  return score / b.keys.length + crossPen
}

function sequence(a: Touch, b: Touch, c: Touch): number {
  let penalty = 0
  // Parncutt Rule 7 (Three-Four-Five): mild agility cost when 3, 4, and 5 occur consecutively.
  const triple = (1 << a.finger) | (1 << b.finger) | (1 << c.finger)
  if (triple === ((1 << 3) | (1 << 4) | (1 << 5))) penalty += 0.16

  // Parncutt Rule 10 & 11 context: thumb or 5th on black flanked by white notes.
  if (b.dark && (b.finger === 1 || b.finger === 5)) {
    const whiteFlanks = (!a.dark ? 1 : 0) + (!c.dark ? 1 : 0)
    if (whiteFlanks > 0) penalty += (b.finger === 1 ? 0.35 : 0.22) * whiteFlanks
  }

  if (a.at === c.at) {
    if (a.at !== b.at) {
      // Keep one position at a turn if the hand can span the interval.
      const turn = a.finger === c.finger ? 0 : 1.24
      if (Math.abs(a.at - b.at) > 7.2) return penalty + turn
      return penalty + turn + (!compatible(a, b) || !compatible(b, c) ? 4 : 0)
    }
    if (c.note.time - a.note.time > 0.32) return penalty
    // Use a cycle of three strong fingers for rapid repeated notes.
    if (
      (a.finger === 3 && b.finger === 2 && c.finger === 1) ||
      (a.finger === 2 && b.finger === 1 && c.finger === 3) ||
      (a.finger === 1 && b.finger === 3 && c.finger === 2)
    ) {
      return penalty - 0.42
    }
    return penalty
  }
  // Balliauw Rule 12: penalize reusing the same finger on notes 1 & 3 across an intermediate note.
  if (a.finger === c.finger && a.at !== c.at && (b.at - a.at) * (c.at - b.at) > 0) {
    penalty += 0.45
  }
  if (b.finger === 1 && (b.at - a.at) * (c.at - b.at) > 0) return penalty
  if (a.at === b.at || b.at === c.at) return penalty
  if (compatible(a, c)) return penalty + 0.11 * Math.min(4, spanEffort(a, c))
  if (a.finger === 1 || c.finger === 1) return penalty + 0.28
  return penalty + 0.69
}

export function motion(old: Pose | undefined, from: Pose, to: Pose): number {
  const dt = to.time - from.time
  if (dt > 1.5) return 0
  const single = from.keys.length === 1 && to.keys.length === 1
  let score = single ? melody(from.keys[0], to.keys[0]) : chordMotion(from, to)
  if (single && old?.keys.length === 1 && to.time - old.time < 1.25) {
    score += sequence(old.keys[0], from.keys[0], to.keys[0])
  }
  // Goebl & Palmer 2013: mild cost below 85 ms inter-onset floor for rapid non-simultaneous steps.
  if (dt > 0 && dt < DEFAULT_MOVE_MODEL.nextFingerMinSec) {
    const over = (DEFAULT_MOVE_MODEL.nextFingerMinSec - dt) / DEFAULT_MOVE_MODEL.nextFingerMinSec
    score += 0.45 * over
  }
  const travel = Math.abs(to.center - from.center)
  const urgency = Math.max(0.18, Math.min(2.6, 0.21 / Math.max(0.02, dt)))
  score += urgency * (0.065 * travel + 0.038 * square(Math.max(0, travel - 1.3)))
  return score * Math.min(1, 1.5 - dt)
}

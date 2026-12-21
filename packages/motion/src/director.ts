import type { Angle } from './views'
import { ease, limit, type Strike } from './action'

export type View = 'auto' | Angle
export const labels: Record<View, string> = {
  auto: 'Auto',
  treble: 'Treble',
  bass: 'Bass',
  touch: 'Key level',
  level: 'Action',
  intimate: 'Overhead',
  pov: 'First person',
}

interface Shot {
  start: number
  end: number
  angle: Angle
}

// Safe contact points in millimetres from the keyboard centre, leaving room
// for each hand and the slow camera move. Only the overhead camera covers all 88 keys.
const coverage: Record<Angle, [number, number]> = {
  treble: [-560, 420],
  bass: [-400, 560],
  touch: [-440, 560],
  level: [-240, 360],
  intimate: [-620, 620],
  pov: [-410, 410],
}

function boundaries(notes: Strike[]) {
  const points = [0]
  let end = 0
  for (const note of notes) end = Math.max(end, note.up)
  // Keep the final chord and the room decay in the same shot.
  end += 1.4
  let best = -Infinity
  let cut = 0
  for (let i = 0; i < notes.length;) {
    const first = notes[i]
    const gap = first.time - (notes[i - 1]?.time ?? 0)
    let last = i + 1
    let velocity = first.velocity
    // Group rolled attacks so we never cut between notes of a chord.
    while (last < notes.length && notes[last].time < first.time + 0.045) {
      velocity = Math.max(velocity, notes[last++].velocity)
    }
    const chord = last - i
    i = last
    const at = first.time - Math.min(0.2, gap * 0.53)
    if (end - at < 4.4) break
    if (at - points.at(-1)! > 11.2 && cut) {
      points.push(cut)
      best = -Infinity
      cut = 0
    }
    const length = at - points.at(-1)!
    if (length < 5.1) continue
    // Prefer a breath, a chord or a strong onset near the end of a phrase.
    const score =
      2 * limit(gap, 0, 0.9) + 0.47 * Math.min(4, chord) + velocity - ((length - 8.3) / 2.55) ** 2
    if (score > best) {
      best = score
      cut = at
    }
  }
  if (cut && end - points.at(-1)! > 10.8) points.push(cut)
  points.push(end)
  return points
}

function compose(shots: Shot[], low: number, high: number, attacks: number, final: boolean): Angle {
  const width = high - low
  const busy = ease((attacks - 4.5) / 2.2)
  const weights: Record<Angle, number> = {
    treble: 1.19,
    bass: 1.15 + 0.27 * busy,
    touch: (width < 580 ? 1.19 : 1.03) - 0.38 * busy,
    level: (width < 580 ? 1.17 : 1.01) - 0.38 * busy,
    pov: (width < 640 ? 1.12 : 0.94) - 0.12 * busy,
    // The last shot shows all 88 keys.
    intimate: final ? 2.1 : (width > 620 ? 1.32 : 0.97) + 0.48 * busy,
  }
  let best = -Infinity
  let selected: Angle = 'intimate'
  for (const angle of Object.keys(weights) as Angle[]) {
    const [left, right] = coverage[angle]
    if (low < left || high > right) continue
    let score = weights[angle]
    if (!shots.length && angle === 'treble') score += 1
    for (let n = 1; n <= Math.min(4, shots.length); n++) {
      if (shots.at(-n)!.angle === angle) score -= 7 / (n * n)
    }
    if (score > best) {
      best = score
      selected = angle
    }
  }
  return selected
}

export class Director {
  private readonly shots: Shot[] = []

  constructor(notes: Strike[]) {
    const times = boundaries(notes)
    let cursor = 0
    let active: Strike[] = []
    for (let i = 1; i < times.length; ++i) {
      const start = times[i - 1],
        end = times[i]
      // Keep long holds even when many short notes follow in the other hand.
      active = active.filter((n) => n.up > start - 0.22)
      while (cursor < notes.length && notes[cursor].time < end + 0.25) {
        active.push(notes[cursor++])
      }
      let low = Infinity,
        high = -Infinity
      for (const note of active) {
        low = Math.min(low, note.x)
        high = Math.max(high, note.x)
      }
      const density = active.length / (end - start)
      const angle = compose(this.shots, low, high, density, i === times.length - 1 && i > 1)
      const previous = this.shots.at(-1)
      if (previous?.angle === angle) previous.end = end
      else this.shots.push({ start, end, angle })
    }
  }

  at(t: number, view: View) {
    if (view !== 'auto') return { angle: view, scale: 1 }
    let first = 0,
      end = this.shots.length
    while (first + 1 < end) {
      const mid = (first + end) >> 1
      if (this.shots[mid].start > t) end = mid
      else first = mid
    }
    const shot = this.shots[first]
    const phase = ease((t - shot.start) / (shot.end - shot.start))
    const amount = shot.angle === 'intimate' ? 0.014 : shot.angle === 'pov' ? 0.018 : 0.041
    return { angle: shot.angle, scale: 1 + amount * (first % 2 ? 1 - phase : phase) }
  }
}

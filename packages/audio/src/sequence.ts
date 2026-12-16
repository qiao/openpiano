import type { Note, Pedal, Score } from '@openpiano/score'
import calibration from './calibration.json'

/** Event positions use the score clock. Sound lengths use the audio clock. */
export interface Sound {
  time: number
  sample: string
  speed: number
  level: number
  /** Start and length of a segment in the source recording. */
  offset: number
  length: number
  /** When a damper touches the string, in score seconds. */
  release: number
  /** Time for the damped string to lose 60 dB, in real seconds. */
  decay: number
}

const { layers, keys, resonances } = calibration

function velocityLayer(v: number): number {
  for (let i = 0; i < layers.length; i++) {
    if (v <= layers[i]) return i + 1
  }
  return layers.length
}

function dbToLinear(db: number): number {
  return 10 ** (db / 20)
}

function noteSound(
  note: Pick<Note, 'pitch' | 'time' | 'velocity'>,
  release: number,
  repeated: boolean,
): Sound {
  const { pitch, time, velocity } = note
  const cal = keys[pitch - 21]
  const midiVel = Math.max(1, Math.min(127, Math.round(velocity * 127)))
  const layer = velocityLayer(midiVel)
  const trim = dbToLinear(cal.gains[layer - 1])
  const decay = repeated ? 0.13 : cal.release
  return {
    time,
    sample: `${cal.root}-${layer}`,
    speed: 2 ** ((pitch - cal.root + cal.tune / 100) / 12),
    level: (0.012 + 0.72 * velocity ** 1.48) * trim,
    offset: 0,
    length: Infinity,
    release,
    decay,
  }
}

/** A computer key has no velocity sensor. Its damper is controlled by key-up. */
export function keySound(pitch: number) {
  return noteSound({ pitch, time: 0, velocity: 0.68 }, Infinity, false)
}

function resonanceSound(note: Note, releaseTime: number): Sound | undefined {
  const index = note.pitch - 21
  if (index < 0 || index >= resonances.length) return undefined
  const res = resonances[index]
  const held = Math.max(0, releaseTime - note.time)
  const midiVel = Math.max(1, Math.min(127, Math.round(note.velocity * 127)))
  const kind = midiVel >= 45 ? 'L' : midiVel >= 31 ? 'S' : 'V3'
  const rtDecay = kind === 'L' ? res.decayL : kind === 'S' ? res.decayS : res.decayV3
  const attenuation = dbToLinear(-rtDecay * held)
  // Skip inaudible resonance tails on very long held notes.
  if (attenuation < 0.015) return undefined
  const cal = keys[index]
  return {
    time: releaseTime,
    sample: `harm${kind}-${res.root}`,
    speed: 2 ** ((note.pitch - res.root + cal.tune / 100) / 12),
    level: 0.065 * (0.12 + 0.88 * note.velocity) * attenuation,
    offset: 0,
    length: Infinity,
    release: Infinity,
    decay: 0,
  }
}

function mechanical(time: number, offset: number, length: number, level: number): Sound {
  return { time, sample: 'mechanics', speed: 1, level, offset, length, release: Infinity, decay: 0 }
}

function dampAt(pedals: Pedal[], release: number) {
  let low = 0
  let high = pedals.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (pedals[mid].time <= release) low = mid + 1
    else high = mid
  }
  if (!low) return release
  const pedal = pedals[low - 1]
  return Math.max(release, pedal.time + pedal.duration)
}

export function sequence(score: Score): Sound[] {
  const timeline: Sound[] = []
  const pedals = Array.from({ length: 16 }, () => [] as Pedal[])
  // The piano has a single physical pedal even in a file with two staves.
  let down = -1
  let change = 0
  for (const pedal of score.pedals) {
    const ch = pedal.channel >= 0 && pedal.channel < 16 ? pedal.channel : 0
    pedals[ch].push(pedal)
    if (pedal.time > down + 0.003) {
      if (down >= 0) timeline.push(mechanical(down, 47 + 1.5 * (change % 2), 1.49, 0.022))
      timeline.push(mechanical(pedal.time, 44 + 1.5 * (change % 2), 1.49, 0.015))
      change++
    }
    down = Math.max(down, pedal.time + pedal.duration)
  }
  if (down >= 0) timeline.push(mechanical(down, 47 + 1.5 * (change % 2), 1.49, 0.022))

  const next = new Float64Array(128).fill(Infinity)
  for (let i = score.notes.length - 1; i >= 0; i--) {
    const note = score.notes[i]
    const { pitch, time, duration, velocity } = note
    if (pitch < 21 || pitch > 108) continue
    const ch = note.channel >= 0 && note.channel < 16 ? note.channel : 0
    const again = next[pitch]
    const lift = Math.min(time + duration, again)
    const damp = dampAt(pedals[ch], lift)
    const repeated = again <= damp
    timeline.push(noteSound(note, Math.min(damp, again), repeated))
    // When dampers fall back onto vibrating strings with the pedal up, trigger sympathetic release resonance.
    if (!repeated && damp <= lift + 0.002) {
      const resonance = resonanceSound(note, lift)
      if (resonance) timeline.push(resonance)
    }
    timeline.push(mechanical(lift, (pitch - 21) * 0.5, 0.49, 0.014 * Math.sqrt(velocity)))
    next[pitch] = time
  }
  return timeline.sort((a, b) => a.time - b.time)
}

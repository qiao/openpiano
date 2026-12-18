import type { Bank } from './bank'
import type { Sound } from './sequence'

// Fixed reflections make the same score sound the same on each export.
let room: AudioBuffer | undefined
function roomImpulse(context: BaseAudioContext) {
  const sampleRate = context.sampleRate
  if (room?.sampleRate === sampleRate) return room
  const buffer = context.createBuffer(2, Math.round(sampleRate * 1.45), sampleRate)
  let seed = 67483
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    let previous = 0
    let power = 0
    for (let frame = Math.round(0.023 * sampleRate); frame < data.length; frame++) {
      const t = frame / sampleRate
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      const noise = seed / 2147483648 - 1
      previous += (noise - previous) * (0.55 - 0.26 * t)
      const reflection = previous * Math.min(1, (t - 0.023) * 18) * Math.exp(-5.7 * t)
      data[frame] = reflection
      power += reflection * reflection
    }
    const scale = 0.84 / Math.sqrt(power)
    for (let frame = 0; frame < data.length; frame++) data[frame] *= scale
    data[Math.round(sampleRate * (channel ? 0.017 : 0.013))] = 0.45
    data[Math.round(sampleRate * (channel ? 0.032 : 0.037))] = -0.26
    data[Math.round(sampleRate * (channel ? 0.049 : 0.054))] = 0.18
  }
  room = buffer
  return buffer
}

// Preserve quiet attacks and limit only the peaks of dense chords.
const curve = new Float32Array(4097)
for (let i = 0; i < curve.length; i++) {
  const x = (i / (curve.length - 1) - 0.5) * 8
  const excess = Math.abs(x) - 0.65
  curve[i] = excess <= 0 ? x : Math.sign(x) * (0.65 + 0.33 * Math.tanh(excess / 0.33))
}

export class Instrument {
  private readonly context: BaseAudioContext
  private readonly bank: Bank
  private input: GainNode
  private output: GainNode
  private gate: GainNode
  private liveSources?: Set<AudioBufferSourceNode>

  constructor(context: BaseAudioContext, bank: Bank, volume: number, live = false) {
    this.context = context
    this.bank = bank
    if (live) this.liveSources = new Set()
    this.input = context.createGain()
    const bass = context.createBiquadFilter()
    bass.type = 'highpass'
    bass.frequency.value = 22
    bass.Q.value = 0.3
    const treble = context.createBiquadFilter()
    treble.type = 'highshelf'
    treble.frequency.value = 6000
    treble.gain.value = -0.4
    this.input.connect(bass).connect(treble)
    const reverb = context.createConvolver()
    reverb.normalize = false
    reverb.buffer = roomImpulse(context)
    const wet = context.createGain()
    wet.gain.value = 0.22
    const mix = context.createGain()
    mix.gain.value = 1.5 / 4
    treble.connect(mix)
    treble.connect(reverb).connect(wet).connect(mix)
    const limiter = context.createWaveShaper()
    limiter.curve = curve
    limiter.oversample = '2x'
    this.output = context.createGain()
    this.output.gain.value = volume
    this.gate = context.createGain()
    mix.connect(limiter).connect(this.output).connect(this.gate).connect(context.destination)
  }

  setVolume(level: number) {
    this.output.gain.setTargetAtTime(level, this.context.currentTime, 0.009)
  }

  /** Convert score time to the audio clock without changing the pitch. */
  schedule(sound: Sound, zero: number, speed: number, earliest: number) {
    const start = zero + sound.time / speed
    const when = Math.max(earliest, start)
    const release = zero + sound.release / speed
    if (release + sound.decay <= when) return
    if (this.liveSources && !this.bank.has(sound.sample)) return
    const sample = this.bank.get(sound.sample)
    const seconds = Math.min(sample.duration - sound.offset, sound.length) / sound.speed
    const end = Math.min(start + seconds, release + sound.decay)
    if (end - when < 0.001) return
    // A seek into a held note starts inside the recording. Do not strike it twice.
    const offset = sound.offset + (when - start) * sound.speed
    const source = this.context.createBufferSource()
    source.buffer = sample
    source.playbackRate.value = sound.speed
    const envelope = this.context.createGain()
    const levelAt = (t: number) =>
      t <= release ? sound.level : sound.level * 0.001 ** ((t - release) / sound.decay)
    envelope.gain.setValueAtTime(levelAt(when), when)
    if (release < end) {
      if (release > when) envelope.gain.setValueAtTime(sound.level, release)
      envelope.gain.exponentialRampToValueAtTime(levelAt(end), end)
    }
    source.connect(envelope).connect(this.input)
    source.start(when, offset)
    source.stop(end)
    if (this.liveSources) {
      this.liveSources.add(source)
      source.onended = () => this.liveSources?.delete(source)
    }
    return { source, envelope }
  }

  /** Strike immediately. Damp this voice independently, even on a very short tap. */
  press(sound: Sound) {
    const now = this.context.currentTime
    const voice = this.schedule(sound, now, 1, now)
    if (!voice) throw new Error('The piano samples are not ready.')
    return () => {
      const release = Math.max(now + 0.045, this.context.currentTime)
      const end = release + sound.decay
      voice.envelope.gain.setValueAtTime(sound.level, release)
      voice.envelope.gain.exponentialRampToValueAtTime(sound.level * 0.001, end)
      voice.source.stop(end)
    }
  }

  fadeIn(time: number) {
    this.gate.gain.setValueAtTime(0, time)
    this.gate.gain.linearRampToValueAtTime(1, time + 0.008)
  }

  fadeOut(end: number) {
    const now = this.context.currentTime
    const gain = this.gate.gain
    const at = Math.max(now, end - 0.012)
    gain.cancelScheduledValues(at)
    gain.setValueAtTime(at <= now ? gain.value : 1, at)
    gain.linearRampToValueAtTime(0, end)
  }

  stop() {
    const finish = this.context.currentTime + 0.012
    this.fadeOut(finish)
    for (const source of this.liveSources ?? []) source.stop(finish)
    this.liveSources?.clear()
    setTimeout(() => {
      this.input.disconnect()
      this.gate.disconnect()
    }, 40)
  }
}

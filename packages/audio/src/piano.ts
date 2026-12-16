import type { Score } from '@openpiano/score'
import { Bank } from './bank'
import { Instrument } from './instrument'
import { keySound, sequence, type Sound } from './sequence'
import { PlaybackSession } from './session'

export interface RenderOptions {
  /** Start and end use score seconds. */
  from?: number
  to?: number
  speed?: number
  volume?: number
  sampleRate?: number
  signal?: AbortSignal
}

interface Performance {
  events: Sound[]
  bank: Bank
  duration: number
}

interface Playback {
  context: AudioContext
  instrument: Instrument
  timer: ReturnType<typeof setInterval>
  zero: number
}

function clamp(n: number, min: number, max: number) {
  if (!Number.isFinite(n)) throw new RangeError('The audio setting must be a finite number.')
  return Math.min(max, Math.max(min, n))
}

// The longest lossless bass sample rings ~25 seconds. Allow for tuning and transposition.
function firstEvent(events: Sound[], from: number, speed: number) {
  const oldest = from - 28 * speed
  let low = 0
  let high = events.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (events[mid].time < oldest) low = mid + 1
    else high = mid
  }
  return low
}

function audibleTime(context: AudioContext) {
  const timestamp = context.getOutputTimestamp?.()
  if (timestamp?.contextTime && timestamp.performanceTime) {
    const elapsed = Math.max(0, (performance.now() - timestamp.performanceTime) / 1000)
    return Math.min(context.currentTime, timestamp.contextTime + elapsed)
  }
  return context.currentTime - (context.outputLatency || context.baseLatency || 0)
}

export class Piano {
  private readonly session = new PlaybackSession()
  private performance?: Performance
  private context?: AudioContext
  private playback?: Playback
  private keyboard?: { bank: Bank; instrument: Instrument }
  private position = 0
  private rate = 1
  private level = 0.85
  private request = 0
  private starting = false
  private seeking = false
  private visibilityBound = false

  private readonly onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) return
    if (!this.playback || !this.context) return
    if ((this.context.state as string) !== 'running') {
      this.session.activate(this.context)
    }
  }

  load(score: Score, keepSession = false) {
    this.stopPlayback()
    if (!keepSession) this.session.deactivate()
    const events = sequence(score)
    const bank = new Bank(events, this.performance?.bank)
    this.performance?.bank.cancel()
    this.performance = { events, duration: score.duration, bank }
    this.position = 0
  }

  /**
   * Unlock the audio context and promote iOS/mobile audio to the media playback session
   * synchronously inside a user gesture before async MIDI or sample fetches begin.
   */
  unlock() {
    this.context ??= new AudioContext({ latencyHint: 'interactive' })
    if (!this.visibilityBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange)
      this.visibilityBound = true
    }
    this.session.activate(this.context)
  }

  /** Warm only the samples needed around `[fromSeconds, fromSeconds + lookaheadSeconds]`. */
  async prepareWindow(fromSeconds = 0, lookaheadSeconds = 12) {
    await this.current().bank.prepareRange(fromSeconds, lookaheadSeconds)
  }

  /** One velocity layer covers all 88 clickable keys with 30 distinct recordings. */
  prepareKeys() {
    this.unlock()
    const bank = new Bank(
      Array.from({ length: 88 }, (_, i) => keySound(i + 21)),
      this.performance?.bank,
    )
    this.keyboard = { bank, instrument: new Instrument(this.context!, bank, this.level, true) }
    return bank.prepare()
  }

  closeKeys() {
    this.keyboard?.bank.cancel()
    this.keyboard?.instrument.stop()
    this.keyboard = undefined
    this.session.deactivate()
  }

  pressKey(pitch: number) {
    const keyboard = this.keyboard
    if (!keyboard) throw new Error('Prepare the keyboard first.')
    this.unlock()
    return keyboard.instrument.press(keySound(pitch))
  }

  get time() {
    const run = this.playback
    if (run) {
      const heard = (audibleTime(run.context) - run.zero) * this.rate
      this.position = Math.max(this.position, Math.min(this.current().duration, heard))
    }
    return this.position
  }

  get playing() {
    return (!!this.playback || this.seeking) && this.time < this.current().duration
  }

  /** False while the browser holds the audio clock, for example before a user gesture. */
  get audible() {
    return this.context?.state === 'running'
  }

  get volume() {
    return this.level
  }

  set volume(value: number) {
    this.level = clamp(value, 0, 1)
    this.playback?.instrument.setVolume(this.level)
    this.keyboard?.instrument.setVolume(this.level)
  }

  get speed() {
    return this.rate
  }

  set speed(value: number) {
    const speed = clamp(value, 0.25, 2)
    if (this.rate === speed) return
    const position = this.time
    this.rate = speed
    if (this.playback) this.seek(position)
  }

  /** Call this method in a user gesture. The audio clock drives the animation. */
  async play(fromSeconds?: number) {
    const piece = this.current()
    this.stopPlayback()
    if (fromSeconds !== undefined) this.position = clamp(fromSeconds, 0, piece.duration)
    if (this.position >= piece.duration) this.position = 0
    const request = ++this.request
    this.starting = true
    this.unlock()
    const context = this.context!
    try {
      await Promise.all([
        context.resume(),
        piece.bank.prepareRange(this.position, 14 * this.rate, 28 * this.rate),
      ])
    } catch (err) {
      if (this.request === request) this.session.deactivate()
      throw err
    } finally {
      if (this.request === request) this.starting = false
    }
    if (this.request === request) {
      this.start(context)
      // Keep streaming the remaining samples smoothly ahead of the playhead.
      void piece.bank.prepare().catch(() => {})
    }
  }

  pause() {
    this.stopPlayback()
    this.session.deactivate()
  }

  seek(seconds: number) {
    const piece = this.current()
    const position = clamp(seconds, 0, piece.duration)
    const active = !!this.playback || this.seeking || this.starting
    const context = this.playback?.context ?? this.context
    this.request++
    this.starting = false
    this.seeking = false
    this.stop()
    this.position = position
    if (!active || !context) return
    if ((context.state as string) !== 'running') this.unlock()
    if (piece.bank.hasRange(position, 10 * this.rate, 28 * this.rate)) {
      this.start(context)
    } else {
      const request = ++this.request
      this.seeking = true
      void piece.bank
        .prepareRange(position, 14 * this.rate, 28 * this.rate)
        .then(() => {
          if (this.request !== request) return
          this.seeking = false
          this.start(context)
          void piece.bank.prepare().catch(() => {})
        })
        .catch(() => {
          if (this.request === request) {
            this.seeking = false
            this.session.deactivate()
          }
        })
    }
  }

  private start(context: AudioContext) {
    const { bank, duration, events } = this.current()
    if (this.position >= duration) return
    const instrument = new Instrument(context, bank, this.level, true)
    const start = context.currentTime + 0.025
    const speed = this.rate
    const zero = start - this.position / speed
    let cursor = firstEvent(events, this.position, speed)
    if (this.position > 0) instrument.fadeIn(start)
    instrument.fadeOut(zero + duration / speed)
    const advance = () => {
      const now = context.currentTime
      const horizon = (now + 2 - zero) * speed
      while (cursor < events.length && events[cursor].time < horizon) {
        instrument.schedule(events[cursor++], zero, speed, Math.max(now, start))
      }
      if (this.time >= duration) {
        this.stop()
        this.session.deactivate()
      }
    }
    this.playback = { context, instrument, zero, timer: setInterval(advance, 120) }
    advance()
  }

  private stopPlayback() {
    this.request++
    this.starting = false
    this.seeking = false
    this.position = this.time
    this.stop()
  }

  private current() {
    if (!this.performance) throw new Error('Load a MIDI file first.')
    return this.performance
  }

  private stop() {
    if (!this.playback) return
    clearInterval(this.playback.timer)
    this.playback.instrument.stop()
    this.playback = undefined
  }

  /** Render with the same attack, damping and room model used for live playback. */
  async render(options: RenderOptions = {}): Promise<AudioBuffer> {
    const piece = this.current()
    const { bank, duration, events } = piece
    const from = clamp(options.from ?? 0, 0, duration)
    const to = clamp(options.to ?? duration, 0, duration)
    const speed = clamp(options.speed ?? this.rate, 0.25, 2)
    const volume = clamp(options.volume ?? this.level, 0, 1)
    const rate = Math.round(clamp(options.sampleRate ?? 48000, 8000, 96000))
    const frames = Math.round(((to - from) / speed) * rate)
    if (frames < 1) throw new Error('The audio export range is empty.')
    options.signal?.throwIfAborted()
    await bank.prepare(options.signal)
    if (this.performance !== piece) throw new Error('The score changed during export.')
    const chunk = rate * 120
    let result: AudioBuffer | undefined
    for (let i = 0; i < frames; i += chunk) {
      options.signal?.throwIfAborted()
      const length = Math.min(chunk, frames - i)
      // Rebuild the room response before a cut. The extra frames stay out of the file.
      const before = Math.min(Math.round((from / speed) * rate) + i, Math.round(1.6 * rate))
      const zero = (before - i) / rate - from / speed
      const context = new OfflineAudioContext(2, length + before, rate)
      const instrument = new Instrument(context, bank, volume)
      const until = ((length + before) / rate - zero) * speed
      for (
        let j = firstEvent(events, -zero * speed, speed);
        j < events.length && events[j].time < until;
        j++
      ) {
        instrument.schedule(events[j], zero, speed, 0)
      }
      if (to === duration && i + length === frames) instrument.fadeOut((length + before) / rate)
      const audio = await context.startRendering()
      options.signal?.throwIfAborted()
      if (length === frames && before === 0) return audio
      result ??= new AudioBuffer({ sampleRate: rate, numberOfChannels: 2, length: frames })
      for (let channel = 0; channel < 2; channel++) {
        result.copyToChannel(audio.getChannelData(channel).subarray(before), channel, i)
      }
    }
    return result!
  }

  dispose() {
    this.pause()
    this.closeKeys()
    if (this.visibilityBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
      this.visibilityBound = false
    }
    this.performance?.bank.cancel()
    this.performance = undefined
    this.position = 0
    void this.context?.close()
    this.context = undefined
    this.session.dispose()
  }
}

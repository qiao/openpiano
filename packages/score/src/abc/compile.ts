import type { Tone } from '../midi/write'

export interface AbcScore {
  title: string
  composer: string
  tones: Tone[]
  /** Faults that the writer of the text can correct, for example a bar with a wrong length. */
  warnings: string[]
}

/** One written note, before the key and the bar give it a pitch. */
interface Written {
  letter: string
  /** The accidental in semitones, or null when the note has none. */
  accidental: number | null
  octave: number
  length: number
  tie: boolean
}

type Item =
  | { kind: 'notes'; notes: Written[]; scale: number; tie: boolean; short: boolean; loud: boolean }
  | { kind: 'grace'; notes: Written[] }
  | { kind: 'rest'; length: number; bars: number }
  | { kind: 'bar'; text: string; ending: number }
  | { kind: 'tuplet'; notes: number; time: number; count: number }
  | { kind: 'broken'; factor: number }
  | { kind: 'field'; name: string; value: string }
  | { kind: 'dynamic'; velocity: number }
  | { kind: 'overlay' }

interface Voice {
  id: string
  items: Item[]
  clef: 'treble' | 'bass' | ''
  /** The shift in semitones from `octave=` and `transpose=`. */
  shift: number
}

/** A tone with its position and its length in whole notes. */
interface Draft {
  pitch: number
  at: number
  length: number
  velocity: number
  voice: number
}

const STEPS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
const FIFTHS: Record<string, number> = { C: 0, D: 2, E: 4, F: -1, G: 1, A: 3, B: 5 }
const MODES: Record<string, number> = {
  maj: 0,
  ion: 0,
  mix: -1,
  dor: -2,
  min: -3,
  aeo: -3,
  m: -3,
  phr: -4,
  loc: -5,
  lyd: 1,
}
const LOUDNESS: Record<string, number> = {
  pppp: 0.14,
  ppp: 0.2,
  pp: 0.3,
  p: 0.42,
  mp: 0.54,
  mf: 0.66,
  f: 0.78,
  ff: 0.9,
  fff: 1,
  ffff: 1,
  sfz: 0.92,
}
const FIELD = /^[A-Za-z+]:/
const LIMIT = 20000

function fraction(digits: string, slashes: string, divisor: string) {
  const top = digits ? Number(digits) : 1
  const bottom = divisor ? Number(divisor) : slashes ? 2 ** slashes.length : 1
  return top / (bottom || 1)
}

/** The accidentals of a key, for each note letter. */
function signature(value: string) {
  const result: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 }
  const match = /^\s*([A-G])([#b]?)\s*([A-Za-z]*)/.exec(value)
  if (match) {
    const word = match[3].toLowerCase()
    const mode = word === 'm' ? -3 : (MODES[word.slice(0, 3)] ?? 0)
    const count =
      FIFTHS[match[1]] + (match[2] === '#' ? 7 : match[2] === 'b' ? -7 : 0) + (word ? mode : 0)
    for (let i = 0; i < Math.abs(count) && i < 7; i++) {
      if (count > 0) result['FCGDAEB'[i]] = 1
      else result['BEADGCF'[i]] = -1
    }
  }
  // A key can add its own accidentals, for example `K:D exp _b ^f`.
  for (const [, mark, letter] of value.matchAll(/(?:^|\s)(\^\^|\^|__|_|=)([a-gA-G])(?=\s|$)/g)) {
    result[letter.toUpperCase()] = { '^^': 2, '^': 1, __: -2, _: -1, '=': 0 }[mark] ?? 0
  }
  return result
}

function meter(value: string) {
  const text = value.trim()
  if (text === 'C') return 1
  if (text === 'C|') return 1
  const match = /^\(?([\d+\s]+)\)?\s*\/\s*(\d+)/.exec(text)
  if (!match) return 0
  const denom = Number(match[2])
  if (!(denom > 0)) return 0
  const beats = match[1].split('+').reduce((sum, part) => sum + Number(part), 0)
  return beats > 0 ? beats / denom : 0
}

/** The seconds for one whole note. */
function tempo(value: string, unit: number) {
  const clampWhole = (seconds: number) =>
    Number.isFinite(seconds) && seconds > 0 ? Math.min(30, Math.max(0.1, seconds)) : 0
  const text = value.replace(/"[^"]*"/g, ' ')
  const match = /((?:\d+\s*\/\s*\d+\s*)+)=\s*(\d+(?:\.\d+)?)/.exec(text)
  if (match) {
    let beat = 0
    for (const [, top, bottom] of match[1].matchAll(/(\d+)\s*\/\s*(\d+)/g)) {
      const d = Number(bottom)
      if (d > 0) beat += Number(top) / d
    }
    const bpm = Number(match[2])
    return beat > 0 && bpm > 0 ? clampWhole(60 / (beat * bpm)) : 0
  }
  const old = /C\s*=\s*(\d+)/.exec(text)
  if (old && Number(old[1]) > 0 && unit > 0) return clampWhole(60 / (unit * Number(old[1])))
  const plain = /(\d+(?:\.\d+)?)/.exec(text)
  // A plain number counts quarter notes. Most writers mean this.
  return plain && Number(plain[1]) > 0 ? clampWhole(240 / Number(plain[1])) : 0
}

class Reader {
  readonly voices: Voice[] = []
  readonly unknown = new Set<string>()
  private current: Voice | undefined

  voice(value: string) {
    const [id = '', ...rest] = value.trim().split(/\s+/)
    let voice = this.voices.find((v) => v.id === id)
    if (!voice) {
      voice = { id, items: [], clef: '', shift: 0 }
      this.voices.push(voice)
    }
    this.settings(voice, rest.join(' '))
    return (this.current = voice)
  }

  settings(voice: Voice, value: string) {
    const clef = /(?:clef\s*=\s*)?"?\b(treble|bass|alto|tenor)/.exec(value)
    if (clef) voice.clef = clef[1] === 'bass' ? 'bass' : clef[1] === 'treble' ? 'treble' : ''
    const octave = /octave\s*=\s*(-?\d+)/.exec(value)
    const transpose = /transpose\s*=\s*(-?\d+)/.exec(value)
    if (octave || transpose) {
      voice.shift = 12 * Number(octave?.[1] ?? 0) + Number(transpose?.[1] ?? 0)
    }
  }

  private get target() {
    return (this.current ??= this.voices[0] ?? this.voice('1'))
  }

  field(name: string, value: string) {
    if (name === 'V') this.voice(value)
    else if ('KMLQ'.includes(name)) this.target.items.push({ kind: 'field', name, value })
  }

  private note(text: string): [Written, number] | undefined {
    const match = /^(\^\^|\^|__|_|=)?([A-Ga-g])([,']*)(\d*)(\/*)(\d*)\s*(-?)/.exec(text)
    if (!match) return
    const [all, mark, letter, marks, digits, slashes, divisor, tie] = match
    let octave = letter === letter.toLowerCase() ? 1 : 0
    for (const m of marks) octave += m === "'" ? 1 : -1
    const accidental = mark ? ({ '^^': 2, '^': 1, __: -2, _: -1, '=': 0 }[mark] ?? 0) : null
    return [
      {
        letter: letter.toUpperCase(),
        accidental,
        octave,
        length: fraction(digits, slashes, divisor),
        tie: tie === '-',
      },
      all.length,
    ]
  }

  /** Read one line of music. */
  music(line: string) {
    // An inline voice field can change the target voice in the middle of a line.
    const add = (item: Item) => this.target.items.push(item)
    let short = false
    let loud = false
    let i = 0
    const push = (notes: Written[], scale: number, tie: boolean) => {
      this.target.items.push({ kind: 'notes', notes, scale, tie, short, loud })
      short = loud = false
    }
    while (i < line.length) {
      const rest = line.slice(i)
      const c = rest[0]
      let match: RegExpExecArray | null
      if (c === '%') break
      if (c === '"') {
        const end = rest.indexOf('"', 1)
        i += end < 0 ? rest.length : end + 1
      } else if ((match = /^!([^!\s]{1,24})!/.exec(rest))) {
        const name = match[1]
        if (Object.hasOwn(LOUDNESS, name)) add({ kind: 'dynamic', velocity: LOUDNESS[name] })
        else if (name === 'staccato') short = true
        else if (name === 'accent' || name === '>' || name === 'marcato') loud = true
        i += match[0].length
      } else if ((match = /^\[([A-Za-z]):([^\]]*)\]/.exec(rest))) {
        this.field(match[1], match[2])
        i += match[0].length
      } else if (
        (match =
          /^(?:\[\|:*|:*\|+\]?\|*:*|::+)(?:(\d)[\d,-]*|\s*\[(\d)[\d,-]*)?|^\[(\d)[\d,-]*/.exec(
            rest,
          ))
      ) {
        const text = match[0].replace(/[\s\d,[-]+$/, '')
        add({ kind: 'bar', text, ending: Number(match[1] ?? match[2] ?? match[3] ?? 0) })
        i += match[0].length
      } else if (c === '[') {
        const notes: Written[] = []
        let j = 1
        while (j < rest.length && rest[j] !== ']') {
          const found = this.note(rest.slice(j))
          if (found) {
            notes.push(found[0])
            j += found[1]
          } else j++
        }
        const tail = /^\](\d*)(\/*)(\d*)\s*(-?)/.exec(rest.slice(j))
        if (notes.length)
          push(notes, tail ? fraction(tail[1], tail[2], tail[3]) : 1, tail?.[4] === '-')
        i += j + (tail ? tail[0].length : 0)
      } else if (c === '{') {
        const end = rest.indexOf('}')
        const inner = rest.slice(1, end < 0 ? rest.length : end)
        const notes: Written[] = []
        for (let j = 0; j < inner.length;) {
          const found = this.note(inner.slice(j))
          if (found) {
            notes.push(found[0])
            j += found[1]
          } else j++
        }
        if (notes.length) add({ kind: 'grace', notes })
        i += end < 0 ? rest.length : end + 1
      } else if ((match = /^\(([2-9])(?::(\d*))?(?::(\d*))?/.exec(rest))) {
        const notes = Number(match[1])
        add({
          kind: 'tuplet',
          notes,
          time: Number(match[2] || 0),
          count: Number(match[3] || notes),
        })
        i += match[0].length
      } else if ((match = /^([zx])(\d*)(\/*)(\d*)/.exec(rest))) {
        add({ kind: 'rest', length: fraction(match[2], match[3], match[4]), bars: 0 })
        i += match[0].length
      } else if ((match = /^[ZX](\d*)/.exec(rest))) {
        add({ kind: 'rest', length: 0, bars: Number(match[1] || 1) })
        i += match[0].length
      } else if ((match = /^(>+|<+)/.exec(rest))) {
        const share = 2 - 0.5 ** match[0].length
        add({ kind: 'broken', factor: c === '>' ? share : 2 - share })
        i += match[0].length
      } else if (c === '&') {
        add({ kind: 'overlay' })
        i++
      } else if (c === '.') {
        short = true
        i++
      } else {
        const found = this.note(rest)
        if (found) {
          push([found[0]], 1, found[0].tie)
          i += found[1]
          continue
        }
        if (c === 'L') loud = true
        // Slurs, decoration letters, spacers and line marks do not change the sound.
        else if (!/[\s()`$\\*~yH-Wh-w\d-]/.test(c)) this.unknown.add(c)
        i++
      }
    }
  }
}

/**
 * Read ABC notation, the text form of a score.
 *
 * The result has the notes in seconds. The first voice is the right hand and the second voice
 * is the left hand, unless a clef or the pitch of a voice shows the opposite.
 */
export function parseAbc(text: string): AbcScore {
  if (text.length > 400000) throw new Error('The ABC text is longer than 400,000 characters.')
  const reader = new Reader()
  const warnings: string[] = []
  const start = { key: '', meter: '', unit: '', tempo: '' }
  let title = ''
  let composer = ''
  let body = false
  let tunes = 0
  let octaves = false
  for (const raw of text.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('```')) continue
    if (line.startsWith('%%')) {
      const rule = /^%%propagate-accidentals\s+(\w+)/.exec(line)
      if (rule) octaves = rule[1] === 'octave'
      continue
    }
    if (line.startsWith('%')) continue
    if (FIELD.test(line) && !/^[A-Ga-g]:\|/.test(line)) {
      const name = line[0]
      const value = line.slice(2).replace(/%.*$/, '').trim()
      if (name === 'X' && ++tunes > 1) {
        warnings.push('The text has more than one tune. Only the first tune plays.')
        break
      }
      if (name === 'T') title ||= value
      else if (name === 'C') composer ||= value
      else if (name === 'V') reader.voice(value)
      else if (body) reader.field(name, value)
      else if (name === 'M') start.meter = value
      else if (name === 'L') start.unit = value
      else if (name === 'Q') start.tempo = value
      else if (name === 'K') {
        start.key = value
        body = true
      }
      continue
    }
    // Some writers leave out the key. Then the first line of music starts the tune.
    body = true
    reader.music(line)
  }

  const full = meter(start.meter)
  const unitFor = (value: string, bar: number) => {
    const match = /(\d+)\s*\/\s*(\d+)/.exec(value)
    if (match) {
      const top = Number(match[1])
      const bottom = Number(match[2])
      if (top > 0 && bottom > 0) return top / bottom
    }
    return bar && bar < 0.75 ? 1 / 16 : 1 / 8
  }
  const firstUnit = unitFor(start.unit, full)
  const tempos = [{ at: 0, whole: tempo(start.tempo, firstUnit) || 2 }]
  const drafts: Draft[] = []
  const lengths: number[] = []
  let faults = 0
  const fault = (message: string) => {
    if (++faults <= 4) warnings.push(message)
  }

  reader.voices.forEach((voice, index) => {
    const name = `Voice ${voice.id || index + 1}`
    let key = signature(start.key)
    let bar = full
    let unit = firstUnit
    let cursor = 0
    let barStart = 0
    let barCount = 1
    let exempt = true
    let velocity = LOUDNESS.mf
    let tuplet = { factor: 1, left: 0 }
    let broken = 1
    let graces: Written[] = []
    let last: { tones: Draft[]; length: number } | undefined
    let tied = new Map<number, Draft>()
    // The pitch of each tied note by its written name. The bar line does not end its accidental.
    let carried = new Map<string, number>()
    const marked = new Map<string, number>()
    const checked = new Set<number>()
    const done = new Set<number>()
    let from = 0
    let second = false
    let skipping = false
    voice.shift += /octave\s*=\s*(-?\d+)/.test(start.key)
      ? 12 * Number(/octave\s*=\s*(-?\d+)/.exec(start.key)![1])
      : 0

    const pitch = (w: Written) => {
      const slot = octaves ? w.letter + w.octave : w.letter
      if (w.accidental != null) marked.set(slot, w.accidental)
      return (
        60 + STEPS[w.letter] + 12 * w.octave + (marked.get(slot) ?? key[w.letter]) + voice.shift
      )
    }
    const scaled = (length: number) => {
      let result = length * unit * broken
      if (tuplet.left > 0) result *= tuplet.factor
      return result
    }
    const advance = () => {
      if (tuplet.left > 0) tuplet.left--
      broken = 1
    }

    const items = voice.items
    for (let i = 0; i < items.length && drafts.length < LIMIT; i++) {
      const item = items[i]
      if (skipping) {
        if (item.kind === 'bar' && item.text.startsWith(':')) {
          skipping = second = false
          from = i + 1
        }
        continue
      }
      if (item.kind === 'bar') {
        const length = cursor - barStart
        const border = /^:|:$|\|\||\|\]|\[\|/.test(item.text) || item.ending > 0
        if (length > 1e-9) {
          if (bar && !exempt && !border && !checked.has(i) && Math.abs(length - bar) > 1e-6) {
            checked.add(i)
            fault(
              `${name}, bar ${barCount}: the notes fill ${+(length / unit).toFixed(3)} units, ` +
                `but the meter gives ${+(bar / unit).toFixed(3)} units.`,
            )
          }
          barCount++
          exempt = false
        }
        if (border) exempt = true
        barStart = cursor
        marked.clear()
        if (item.text.startsWith(':')) {
          if (!done.has(i)) {
            done.add(i)
            second = true
            exempt = true
            carried.clear()
            i = from - 1
            continue
          }
          second = false
          from = i + 1
        }
        if (item.text.endsWith(':')) from = i + 1
        if (item.ending === 1 && second) skipping = true
        continue
      }
      if (item.kind === 'field') {
        if (item.name === 'K') {
          key = signature(item.value)
          reader.settings(voice, item.value)
        } else if (item.name === 'M') bar = meter(item.value)
        else if (item.name === 'L') unit = unitFor(item.value, bar)
        else if (item.name === 'Q') {
          const whole = tempo(item.value, unit)
          if (whole) tempos.push({ at: cursor, whole })
        }
      } else if (item.kind === 'dynamic') velocity = item.velocity
      else if (item.kind === 'overlay') cursor = barStart
      else if (item.kind === 'tuplet') {
        const compound = bar > 0 && Math.round(bar * 8) % 3 === 0 && bar * 8 >= 6
        const time = item.time || [0, 0, 3, 2, 3, 0, 2, 0, 3, 0][item.notes] || (compound ? 3 : 2)
        tuplet = { factor: time / item.notes, left: item.count }
      } else if (item.kind === 'broken') {
        if (last) {
          for (const tone of last.tones) tone.length *= item.factor
          cursor += last.length * (item.factor - 1)
          last.length *= item.factor
        }
        broken = 2 - item.factor
      } else if (item.kind === 'grace') graces = item.notes
      else if (item.kind === 'rest') {
        cursor += item.bars ? item.bars * (bar || 1) : scaled(item.length)
        advance()
        tied.clear()
        carried.clear()
        last = undefined
        graces = []
      } else {
        const length = scaled(item.notes[0].length * item.scale)
        // A grace note takes its time from the start of the note that follows it.
        const grace = graces.length ? Math.min(1 / 32, length / (2 * graces.length)) : 0
        graces.forEach((w, k) => {
          drafts.push({
            pitch: pitch(w),
            at: cursor + k * grace,
            length: grace,
            velocity: velocity * 0.85,
            voice: index,
          })
        })
        const lead = grace * graces.length
        graces = []
        const held = new Map<number, Draft>()
        const names = new Map<string, number>()
        const tones: Draft[] = []
        for (const w of item.notes) {
          const name = w.letter + w.octave
          const p = (w.accidental == null ? carried.get(name) : undefined) ?? pitch(w)
          const own = scaled(w.length * item.scale)
          let tone = tied.get(p)
          if (tone) tone.length = cursor + own - tone.at
          else {
            tone = {
              pitch: p,
              at: cursor + lead,
              length: (own - lead) * (item.short ? 0.5 : 1),
              velocity: Math.min(1, velocity + (item.loud ? 0.12 : 0)),
              voice: index,
            }
            drafts.push(tone)
          }
          tones.push(tone)
          if (w.tie || item.tie) {
            held.set(p, tone)
            names.set(name, p)
          }
        }
        tied = held
        carried = names
        last = { tones, length }
        cursor += length
        advance()
      }
    }
    lengths.push(cursor)
  })

  if (faults > 4) warnings.push(`${faults - 4} more bars have a wrong length.`)
  const longest = Math.max(0, ...lengths)
  reader.voices.forEach((voice, index) => {
    if (lengths[index] > 0 && longest - lengths[index] > 1 / 16 + 1e-9) {
      warnings.push(
        `Voice ${voice.id || index + 1} is shorter than the longest voice by ` +
          `${+((longest - lengths[index]) / firstUnit).toFixed(3)} units. The voices do not end together.`,
      )
    }
  })
  if (reader.unknown.size) {
    warnings.push(`The reader ignored these symbols: ${[...reader.unknown].join(' ')}`)
  }
  if (drafts.length >= LIMIT) warnings.push(`Only the first ${LIMIT} notes play.`)
  const audible = drafts.filter((d) => d.length > 0 && d.pitch >= 0 && d.pitch <= 127)
  if (!audible.length) throw new Error('The ABC text has no notes.')

  // A tempo change in one voice applies to all voices from that position.
  tempos.sort((a, b) => a.at - b.at)
  const seconds = (position: number) => {
    let time = 0
    for (let i = 0; i < tempos.length; i++) {
      const end = Math.min(position, tempos[i + 1]?.at ?? Infinity)
      if (end > tempos[i].at) time += (end - tempos[i].at) * tempos[i].whole
    }
    return time
  }

  // Without a clef, the voice with the higher notes is the right hand.
  const average = reader.voices.map((_, index) => {
    const own = audible.filter((d) => d.voice === index)
    return own.reduce((sum, d) => sum + d.pitch, 0) / (own.length || 1)
  })
  const used = reader.voices.filter((_, index) => audible.some((d) => d.voice === index)).length
  const top = Math.max(...average)
  const staff = reader.voices.map((voice, index) =>
    voice.clef === 'bass'
      ? 1
      : voice.clef === 'treble'
        ? 0
        : average[index] >= Math.min(60, top)
          ? 0
          : 1,
  )
  const tones = audible
    .map((d): Tone => {
      const time = seconds(d.at)
      const tone: Tone = {
        pitch: d.pitch,
        time,
        duration: Math.max(0.02, seconds(d.at + d.length) - time),
        velocity: d.velocity,
      }
      if (used > 1) tone.staff = staff[d.voice]
      return tone
    })
    .sort((a, b) => a.time - b.time || a.pitch - b.pitch)
  return { title, composer, tones, warnings }
}

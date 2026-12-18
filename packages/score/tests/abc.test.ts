import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAbc } from '../src/abc/compile'

/** Read a body with a quarter note as the unit and one second for each whole note bar of 4/4. */
function read(body: string, head = 'M:4/4\nL:1/4\nQ:1/4=240\nK:C') {
  return parseAbc(`X:1\n${head}\n${body}`)
}
const pitches = (body: string, head?: string) => read(body, head).tones.map((t) => t.pitch)
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`)

test('The letters and the octave marks give the pitches', () => {
  assert.deepEqual(pitches('C, C c c'), [48, 60, 72, 72])
  assert.deepEqual(pitches("C D E F | G A B c | c' C,,"), [60, 62, 64, 65, 67, 69, 71, 72, 84, 36])
})

test('The key gives the sharps and the flats', () => {
  assert.deepEqual(pitches('F C G', 'L:1/4\nK:G'), [66, 60, 67])
  assert.deepEqual(pitches('F C G', 'L:1/4\nK:A'), [66, 61, 68])
  assert.deepEqual(pitches('B E A', 'L:1/4\nK:Eb'), [70, 63, 68])
  assert.deepEqual(pitches('B E', 'L:1/4\nK:Dm'), [70, 64])
  assert.deepEqual(pitches('F C G', 'L:1/4\nK:F#m'), [66, 61, 68])
  assert.deepEqual(pitches('F C', 'L:1/4\nK:D dor'), [65, 60])
  assert.deepEqual(pitches('F C G', 'L:1/4\nK:A mix'), [66, 61, 67])
  assert.deepEqual(pitches('F B', 'L:1/4\nK:C lydian'), [66, 71])
  assert.deepEqual(pitches('B f', 'L:1/4\nK:D exp _b ^f'), [70, 78])
})

test('An accidental applies to the end of its bar', () => {
  assert.deepEqual(pitches('^F F f | F'), [66, 66, 78, 65])
  assert.deepEqual(pitches('=F F | F _B B', 'L:1/4\nK:G'), [65, 65, 66, 70, 70])
  assert.deepEqual(pitches('^^C __E'), [62, 62])
  assert.deepEqual(
    parseAbc('%%propagate-accidentals octave\nL:1/4\nK:C\n^F f').tones.map((t) => t.pitch),
    [66, 77],
  )
})

test('The length marks give the durations', () => {
  const { tones } = read('C2 C/2 C/ C3/2 C// C')
  const lengths = [0.5, 0.125, 0.125, 0.375, 0.0625, 0.25]
  let time = 0
  tones.forEach((tone, i) => {
    near(tone.time, time)
    near(tone.duration, lengths[i])
    time += lengths[i]
  })
})

test('The default unit comes from the meter', () => {
  near(parseAbc('M:6/8\nQ:1/4=60\nK:C\nC D').tones[1].time, 0.5)
  near(parseAbc('M:2/4\nQ:1/4=60\nK:C\nC D').tones[1].time, 0.25)
})

test('A chord puts its notes at one time', () => {
  const { tones } = read('[CEG]2 [c2e2]')
  assert.deepEqual(
    tones.map((t) => [t.pitch, t.time, t.duration]),
    [
      [60, 0, 0.5],
      [64, 0, 0.5],
      [67, 0, 0.5],
      [72, 0.5, 0.5],
      [76, 0.5, 0.5],
    ],
  )
})

test('A rest moves the time', () => {
  const { tones } = read('z2 C2 | Z | D')
  near(tones[0].time, 0.5)
  near(tones[1].time, 2)
})

test('A tie joins two notes into one', () => {
  const { tones } = read('C2- C2 | [CE]-[CE] [C-E] [CE]')
  assert.deepEqual(
    tones.map((t) => [t.pitch, t.time, t.duration]),
    [
      [60, 0, 1],
      [60, 1, 0.5],
      [64, 1, 0.5],
      [60, 1.5, 0.5],
      [64, 1.5, 0.25],
      [64, 1.75, 0.25],
    ],
  )
})

test('A tie carries an accidental across the bar line', () => {
  const notes = (body: string, head?: string) =>
    read(body, head).tones.map((t) => [t.pitch, t.time, t.duration])
  assert.deepEqual(notes('^F4- | F2 F2'), [
    [66, 0, 1.5],
    [65, 1.5, 0.5],
  ])
  assert.deepEqual(notes('_B4- | B4- | B4 | B4'), [
    [70, 0, 3],
    [71, 3, 1],
  ])
  assert.deepEqual(notes('=F4- | F2 F2', 'M:4/4\nL:1/4\nQ:1/4=240\nK:G'), [
    [65, 0, 1.5],
    [66, 1.5, 0.5],
  ])
  assert.deepEqual(notes('[D^F]4- | [DF]4'), [
    [62, 0, 2],
    [66, 0, 2],
  ])
  // Only the tied note keeps the accidental. A rest or a new accidental ends the tie.
  assert.deepEqual(pitches('^F4- | f4'), [66, 77])
  assert.deepEqual(pitches('^F4- | =F4'), [66, 65])
  assert.deepEqual(pitches('^F4- | z2 F2'), [66, 65])
  // Going back to the start of a repeat, the first note is read from the key again.
  assert.deepEqual(pitches('|: F4 | ^F4- :| F4'), [65, 66, 65, 66])
})

test('A triplet puts three notes in the time of two', () => {
  const { tones } = read('(3CDE F', 'M:4/4\nL:1/8\nQ:1/4=60\nK:C')
  near(tones[1].time, 1 / 3)
  near(tones[2].time, 2 / 3)
  near(tones[3].time, 1)
  near(read('(5:4:5CDEFG A', 'M:4/4\nL:1/8\nQ:1/4=60\nK:C').tones[5].time, 2)
})

test('A broken rhythm makes one note long and the other note short', () => {
  const dotted = read('C>D E<F')
  assert.deepEqual(
    dotted.tones.map((t) => t.time),
    [0, 0.375, 0.5, 0.625],
  )
})

test('Two voices play at the same time, each on its own staff', () => {
  const lines = parseAbc(
    'X:1\nM:4/4\nL:1/4\nQ:1/4=240\nV:1\nV:2 clef=bass\nK:C\nV:1\nc d e f|\nV:2\nC,4|',
  )
  assert.deepEqual(
    lines.tones.map((t) => [t.pitch, t.time, t.staff]),
    [
      [48, 0, 1],
      [72, 0, 0],
      [74, 0.25, 0],
      [76, 0.5, 0],
      [77, 0.75, 0],
    ],
  )
  const inline = parseAbc('L:1/4\nK:C\n[V:LH] C,2 | D,2 |\n[V:RH] e2 | f2 |')
  assert.deepEqual(
    inline.tones.map((t) => [t.pitch, t.staff]),
    [
      [48, 1],
      [76, 0],
      [50, 1],
      [77, 0],
    ],
  )
  assert.equal(read('C D').tones[0].staff, undefined)
})

test('The dynamics and the accents give the loudness', () => {
  const { tones } = read('!p! C !f! D !accent! E .F')
  assert.deepEqual(
    tones.map((t) => +t.velocity.toFixed(2)),
    [0.42, 0.78, 0.9, 0.78],
  )
  near(tones[3].duration, 0.125)
})

test('A repeat plays its bars two times, and the second time takes the second ending', () => {
  assert.deepEqual(pitches('|: C D :| E'), [60, 62, 60, 62, 64])
  assert.deepEqual(pitches('C D :| E F :|'), [60, 62, 60, 62, 64, 65, 64, 65])
  assert.deepEqual(pitches('|: C D |1 E F :|2 G A |]'), [60, 62, 64, 65, 60, 62, 67, 69])
  assert.deepEqual(pitches('|: C D |[1 E :|[2 G |]'), [60, 62, 64, 60, 62, 67])
  assert.deepEqual(pitches('|: C :: D :|'), [60, 60, 62, 62])
})

test('The tempo can change in the tune', () => {
  const { tones } = parseAbc('L:1/4\nQ:1/4=60\nK:C\nC D [Q:1/4=120] E F')
  assert.deepEqual(
    tones.map((t) => t.time),
    [0, 1, 2, 2.5],
  )
  near(parseAbc('L:1/4\nQ:"Slow" 3/8=40\nK:C\nC D').tones[1].time, 1)
  near(parseAbc('L:1/4\nQ:120\nK:C\nC D').tones[1].time, 0.5)
  near(parseAbc('L:1/4\nK:C\nC D').tones[1].time, 0.5)
})

test('A grace note takes its time from the note that follows it', () => {
  const { tones } = read('{d}c2 C')
  assert.deepEqual(
    tones.map((t) => [t.pitch, t.time]),
    [
      [74, 0],
      [72, 1 / 32],
      [60, 0.5],
    ],
  )
})

test('The reader reports a bar with a wrong length', () => {
  const long = read('C D E F | C D E F G | C4 |')
  assert.equal(long.warnings.length, 1)
  assert.match(long.warnings[0], /bar 2: the notes fill 5 units, but the meter gives 4 units/)
  assert.deepEqual(read('G | C D E F | C4 |').warnings, [])
  assert.deepEqual(read('|: C D E F | C2 :| D2 | C4 |]').warnings, [])
})

test('The reader reports voices that do not end together', () => {
  const { warnings } = parseAbc('M:4/4\nL:1/4\nK:C\nV:1\nc4|c4|\nV:2\nC4|')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Voice 2 is shorter than the longest voice by 4 units/)
})

test('The reader ignores text that is not music', () => {
  const score = parseAbc(
    '```abc\nX:1\nT:Small Song\nC:A Writer\nM:4/4\nL:1/4\nK:C\n% a comment\n"Am"C (D E) F |\nw: la la la la\n~G !trill!A TB c |]\n```',
  )
  assert.equal(score.title, 'Small Song')
  assert.equal(score.composer, 'A Writer')
  assert.deepEqual(
    score.tones.map((t) => t.pitch),
    [60, 62, 64, 65, 67, 69, 71, 72],
  )
  assert.deepEqual(score.warnings, [])
})

test('The reader plays only the first tune and rejects a text without notes', () => {
  const two = parseAbc('X:1\nL:1/4\nK:C\nC D\nX:2\nK:C\nE F')
  assert.equal(two.tones.length, 2)
  assert.match(two.warnings[0], /Only the first tune plays/)
  assert.throws(() => parseAbc('X:1\nT:Empty\nK:C\nz4 |'), /no notes/)
})

test('A transposition and an octave setting move a voice', () => {
  assert.deepEqual(
    parseAbc('L:1/4\nK:C\nV:1 octave=-1\nC D\nV:2 transpose=2\nC,').tones.map((t) => t.pitch),
    [48, 50, 50],
  )
})

test('Malformed meters, unit lengths, tuplets, and prototype dynamic names stay finite', () => {
  const cases = [
    'M:4/0\nK:C\nZ C',
    'L:1/0\nK:C\nC',
    'K:C\n(0::1C',
    'K:C\n!toString!C !constructor!D',
  ]
  for (const abc of cases) {
    const { tones } = parseAbc(abc)
    assert.ok(tones.length >= 1)
    for (const tone of tones) {
      assert.ok(Number.isFinite(tone.time), abc)
      assert.ok(Number.isFinite(tone.duration) && tone.duration > 0, abc)
      assert.ok(Number.isFinite(tone.velocity) && tone.velocity > 0 && tone.velocity <= 1, abc)
    }
  }
})

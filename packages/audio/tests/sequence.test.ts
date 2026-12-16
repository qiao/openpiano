import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import type { Note, Score } from '@openpiano/score'
import { keySound, sequence } from '../src/sequence'

function note(time: number, pitch: number, velocity = 0.6, channel = 0): Note {
  return { id: time, track: 1, time, pitch, duration: 0.3, velocity, channel }
}

function score(notes: Note[]): Score {
  return { title: 'Test', duration: 5, notes, pedals: [] }
}

test('Live keys use the same calibrated attacks as a score and wait for key-up', () => {
  const keys = Array.from({ length: 88 }, (_, i) => keySound(i + 21))
  assert.equal(new Set(keys.map((key) => key.sample)).size, 30)
  for (const [i, key] of keys.entries()) {
    const [attack] = sequence(score([note(0, i + 21, 0.68)]))
    assert.deepEqual(key, { ...attack, release: Infinity })
  }
})

test('Pedal holds strings past the key lift on its own channel', () => {
  const music = score([note(0, 60), note(0, 63, 0.6, 1)])
  music.pedals = [{ time: 0.2, duration: 1.8, channel: 0 }]
  const sounds = sequence(music)
  assert.equal(sounds.find((s) => s.sample.startsWith('60-'))?.release, 2)
  assert.equal(sounds.find((s) => s.sample.startsWith('63-'))?.release, 0.3)
  assert.equal(sounds.filter((s) => s.sample === 'mechanics' && s.time === 0.3).length, 2)
})

test('A new strike damps the old string and pedal changes have one sound', () => {
  const music = score([note(0, 64), note(0.7, 64)])
  music.pedals = [0, 1].map((channel) => ({ time: 0.1, duration: 2.5, channel }))
  const sounds = sequence(music)
  const tones = sounds.filter((s) => s.sample !== 'mechanics' && !s.sample.startsWith('harm'))
  assert.equal(tones[0].release, 0.7)
  assert.equal(tones[1].release, 2.6)
  assert.equal(sounds.filter((s) => s.sample === 'mechanics').length, 4)
})

test('Sympathetic string resonance fires only on undamped pedal-up releases', () => {
  // Soft (V3), medium (S), and loud (L) damped keys released with pedal up.
  const free = score([
    note(0, 60, 20 / 127),
    note(1, 60, 36 / 127),
    note(2, 60, 80 / 127),
    // Undamped treble key (above E6 / MIDI 88) has no dampers and emits no resonance.
    note(3, 96, 80 / 127),
    // Very long held note attenuates sympathetic resonance below threshold.
    { id: 4, track: 1, time: 4, pitch: 60, duration: 12, velocity: 0.6, channel: 0 },
  ])
  const freeRes = sequence(free).filter((s) => s.sample.startsWith('harm'))
  assert.deepEqual(
    freeRes.map((s) => [s.time, s.sample]),
    [
      [0.3, 'harmV3-60'],
      [1.3, 'harmS-60'],
      [2.3, 'harmL-60'],
    ],
  )

  // Holding the sustain pedal past key lift suppresses damper-fall string resonance.
  const pedaled = score([note(0, 60, 0.8)])
  pedaled.pedals = [{ time: 0.1, duration: 1.5, channel: 0 }]
  assert.equal(sequence(pedaled).filter((s) => s.sample.startsWith('harm')).length, 0)
})

test('Every pitch, velocity layer, and string resonance resolves to a local lossless FLAC', () => {
  // One representative MIDI velocity in each of the 16 Accurate-Salamander V6.3 layers.
  const velocities = [1, 27, 33, 38, 43, 48, 53, 59, 65, 72, 80, 88, 96, 104, 112, 120]
  const pitches = Array.from({ length: 88 }, (_, i) => i + 21)
  const music = score(velocities.flatMap((v) => pitches.map((p) => note(v, p, v / 127))))
  const sounds = sequence(music)
  const samples = new Set(sounds.map((s) => s.sample))
  // 480 note FLACs (30 roots x 16 layers) + 69 string resonance FLACs (23 roots x 3) + 1 mechanics.flac
  assert.equal(samples.size, 550)
  for (const name of samples) {
    assert.ok(
      existsSync(new URL(`../../../public/music/grand/${name}.flac`, import.meta.url)),
      name,
    )
  }
  for (const sound of sounds) {
    assert.ok(Number.isFinite(sound.level) && sound.level > 0)
    assert.ok(Math.abs(Math.log2(sound.speed) * 12) <= 1.5)
  }
  const layers = sounds.filter(
    (s) => s.sample.startsWith('60-') && Math.abs(Math.log2(s.speed) * 12) < 0.5,
  )
  assert.equal(layers.length, 16)
  for (let i = 1; i < layers.length; i++) assert.ok(layers[i].level > layers[i - 1].level)
})

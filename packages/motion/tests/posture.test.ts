import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import keys from '../src/data/keys.json'
import { planPerformance } from '@openpiano/fingering'
import { parseMidi } from '@openpiano/score'
import { Performer } from '../src/performer'
import { prepare } from '../src/action'

// The last movement of the Moonlight sonata puts the thumb on a black key in almost each bar.
// The hand is then deep in the keys while the other fingers play white keys.
const bytes = readFileSync(new URL('../../../public/music/classics/031.mid', import.meta.url))
const music = parseMidi(Uint8Array.from(bytes).buffer, 'Moonlight.mid')
const { events } = prepare(planPerformance(music.notes).notes)
const opening = events.filter((e) => e.time < 60)

test('A finger on a white key stays curved when the hand is deep in the keys', () => {
  const player = new Performer(events)
  let notes = 0
  let posts = 0
  let reversed = 0
  for (const event of opening) {
    if (event.dark || event.finger === 1) continue
    player.at(Math.min(event.time + 0.02, (event.time + event.release) / 2))
    const [knuckle, middle, last, pad] = player[event.hand].handJoints[event.finger - 1]
    const length = knuckle.distanceTo(middle) + middle.distanceTo(last) + last.distanceTo(pad)
    const span = knuckle.distanceTo(pad)
    const slope = (Math.asin((knuckle.y - pad.y) / span) * 180) / Math.PI
    notes++
    // A post is a finger that is steep and straight at the same time.
    if (slope > 60 && span / length > 0.9) posts++
    // A reversed finger has its pad nearer to the pianist than its knuckle.
    if (pad.z - knuckle.z > 12) reversed++
  }
  assert.ok(notes > 150, `Only ${notes} notes are on white keys`)
  assert.ok(posts / notes < 0.15, `${posts} of ${notes} fingers stand straight and upright`)
  assert.ok(reversed / notes < 0.03, `${reversed} of ${notes} fingers point back to the pianist`)
})

test('A pad between the black keys is at the centre of the narrow part of its key', () => {
  let deep = 0
  for (const event of opening) {
    if (event.dark || event.finger === 1 || event.touchZ > -56) continue
    const { stem } = keys[event.pitch - 21]
    deep++
    assert.ok(
      Math.abs(event.x - (stem[0] + stem[1]) / 2) < 0.2,
      `The pad for pitch ${event.pitch} at ${event.time.toFixed(2)} s is off centre`,
    )
  }
  assert.ok(deep > 50, `Only ${deep} pads are between the black keys`)
})

test('Wide spans keep middle fingers fanned proportionally without non-thumb pad crossovers', () => {
  for (const [label, relPath] of [
    ['La Campanella', '../../../public/music/classics/195.mid'],
    ['After Rain', '../../../tests/fixtures/after-rain.mid'],
  ] as const) {
    const score = parseMidi(
      Uint8Array.from(readFileSync(new URL(relPath, import.meta.url))).buffer,
      label,
    )
    const { events: scoreEvents } = prepare(planPerformance(score.notes, score.pedals).notes)
    const player = new Performer(scoreEvents)
    const end = label === 'After Rain' ? score.duration : 50
    for (let t = 0; t <= end; t += 0.02) {
      player.at(t)
      for (const h of ['left', 'right'] as const) {
        const hand = player[h]
        for (let i = 1; i < 4; i++) {
          if (label === 'After Rain') {
            assert.ok(
              hand.pads[i + 1].x >= hand.pads[i].x - 0.5,
              `${label} ${h} crossed pads f${i + 1}-f${i + 2} at t=${t.toFixed(2)}s`,
            )
          }
        }
        for (let i = 1; i <= 3; i++) {
          if (!hand.tips[i].touch && hand.tips[i].pin < 0.15) {
            const [knuckle, middle, last, pad] = hand.handJoints[i]
            const boneLengthSum =
              knuckle.distanceTo(middle) + middle.distanceTo(last) + last.distanceTo(pad)
            const ext = knuckle.distanceTo(pad) / boneLengthSum
            assert.ok(
              ext < 0.975,
              `${label} ${h} free f${i + 1} hyper-extended (${ext.toFixed(3)}) at t=${t.toFixed(2)}s`,
            )
          }
        }
        const freeMiddle =
          !hand.tips[1].touch &&
          !hand.tips[2].touch &&
          !hand.tips[3].touch &&
          hand.tips[1].pin < 0.25 &&
          hand.tips[2].pin < 0.25 &&
          hand.tips[3].pin < 0.25
        if (freeMiddle && hand.pads[4].x - hand.pads[0].x > 115) {
          assert.ok(
            hand.pads[2].x - hand.pads[1].x >= 15,
            `${label} ${h} f2-f3 clumped (${(hand.pads[2].x - hand.pads[1].x).toFixed(1)}mm) at t=${t.toFixed(2)}s`,
          )
          assert.ok(
            hand.pads[3].x - hand.pads[2].x >= 15,
            `${label} ${h} f3-f4 clumped (${(hand.pads[3].x - hand.pads[2].x).toFixed(1)}mm) at t=${t.toFixed(2)}s`,
          )
        }
      }
    }
  }
})

test('Long chord rests pause calmly instead of rail-sliding across the keyboard', () => {
  const ballade = parseMidi(
    Uint8Array.from(
      readFileSync(new URL('../../../public/music/classics/048.mid', import.meta.url)),
    ).buffer,
    'Ballade.mid',
  )
  const { events: balladeEvents } = prepare(planPerformance(ballade.notes, ballade.pedals).notes)
  const player = new Performer(balladeEvents)
  const sampleX = (t: number) => {
    player.at(t)
    return player.right.origin.x
  }
  const midSpeed = Math.abs(sampleX(1.8) - sampleX(1.0)) / 0.8
  const prepSpeed = Math.abs(sampleX(3.1) - sampleX(2.65)) / 0.45
  assert.ok(
    midSpeed < prepSpeed * 0.35,
    `Expected mid-rest poise (${midSpeed.toFixed(1)} mm/s) << prep shift (${prepSpeed.toFixed(1)} mm/s)`,
  )
})

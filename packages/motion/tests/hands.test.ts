import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { planPerformance } from '@openpiano/fingering'
import { parseMidi } from '@openpiano/score'
import { prepare } from '../src/action'
import { Performer } from '../src/performer'

test('A finger on a white key does not reach back to a pad far behind its knuckle', () => {
  // On main, 3 contacts in the first minute of this piece have the pad more than 12 mm behind
  // the knuckle, where the finger points back toward the pianist. The one at 12.43 s is 23 mm
  // behind; the guard moves its pad under the knuckle.
  const bytes = readFileSync(new URL('../../../public/music/classics/210.mid', import.meta.url))
  const music = parseMidi(Uint8Array.from(bytes).buffer, '210.mid')
  const { events } = prepare(planPerformance(music.notes, music.pedals).notes)
  const player = new Performer(events)
  let reversed = 0
  for (const e of events) {
    if (e.time >= 60 || e.dark || e.finger === 1) continue
    player.at(Math.min(e.time + 0.02, (e.time + e.release) / 2))
    const [knuckle, , , pad] = player[e.hand].handJoints[e.finger - 1]
    const behind = pad.z - knuckle.z
    if (Math.abs(e.time - 12.43) < 0.01 && e.finger === 2) {
      assert.ok(behind < 12, `the pad at 12.43 s is ${behind.toFixed(1)} mm behind the knuckle`)
    }
    if (behind > 12) reversed++
  }
  assert.ok(reversed < 3, `${reversed} contacts reverse the finger`)
})

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { planFingering } from '@openpiano/fingering'
import keys from '../src/data/keys.json'
import { Action, prepare, surface } from '../src/action'
import { line } from './fixtures'

test('All 88 action parts line up with the keyboard in pitch order', () => {
  assert.equal(keys.length, 88)
  assert.equal(keys.filter((k) => k.black).length, 36)
  for (const [i, key] of keys.entries()) {
    assert.equal(key.pitch, 21 + i)
    assert.ok(key.x > key.limits[0] && key.x < key.limits[1])
    assert.ok(key.stem[0] < key.stem[1])
    if (i) {
      assert.ok(key.x > keys[i - 1].x)
      assert.ok(key.action > keys[i - 1].action)
    }
  }
  assert.equal(surface(false, -4, 0), 0)
  assert.equal(surface(true, -72, 0), 12.5)
  assert.ok(Math.abs(surface(false, -4, 1) + 9.9) < 0.1)
})

test('Only the played key goes down. The hammer strikes and rebounds while the key stays down', () => {
  for (const pitch of [21, 61, 108]) {
    const {
      keysDown,
      events: [n],
    } = prepare(planFingering(line([pitch], 1)))
    const action = new Action(keysDown)
    const key = (pitch - 21) * 2
    assert.ok(action.at(n.down).every((v) => v === 0))
    const halfway = action.at((n.down + n.time) / 2)
    assert.ok(Math.abs(halfway[key] - 0.5) < 1e-5)
    assert.ok(halfway[key + 1] < halfway[key])
    assert.deepEqual(
      Array.from(action.at(n.time).keys()).filter((i) => action.data[i] > 0),
      [key, key + 1],
    )
    assert.equal(action.data[key + 1], 1)
    const held = action.at(n.time + 0.1)
    assert.equal(held[key], 1)
    assert.ok(held[key + 1] > 0.4 && held[key + 1] < 0.5)
    assert.ok(action.at(n.up).every((v) => v === 0))
  }
})

test('A fast repeat lets the same physical key reset before the next stroke', () => {
  const { keysDown, events } = prepare(planFingering(line([60, 60, 60], 0.09)))
  const action = new Action(keysDown)
  for (const [i, n] of events.entries()) {
    assert.equal(action.at(n.time)[78], 1)
    if (i) {
      assert.ok(events[i - 1].up <= n.down)
      assert.equal(action.at(n.down)[78], 0)
    }
  }
})

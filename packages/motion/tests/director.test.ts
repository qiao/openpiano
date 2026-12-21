import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { PerspectiveCamera, Vector3 } from 'three'
import cameras from '../src/data/views.json'
import { Director } from '../src/director'
import { prepare } from '../src/action'
import type { PlayedNote } from '@openpiano/score'
import { line } from './fixtures'

function phrase(beat: number) {
  const notes: PlayedNote[] = line(
    Array.from({ length: 60 }, (_, i) => (i % 4 === 0 ? [48, 60, 72] : 65)),
    beat,
    beat * 0.66,
  ).map((n) => ({
    ...n,
    hand: n.pitch < 60 ? 'left' : 'right',
    finger: n.pitch === 65 ? 3 : 1,
    release: n.time + n.duration,
  }))
  return prepare(notes).events
}

test('Manual cameras stay fixed and film cuts move to new onsets when the tempo changes', () => {
  function firstCut(step: number) {
    const notes = phrase(step)
    const director = new Director(notes)
    const first = director.at(0, 'auto')
    for (let i = 1; i < 1300; i++) {
      const t = i * 0.01
      assert.deepEqual(director.at(t, 'touch'), { angle: 'touch', scale: 1 })
      if (director.at(t, 'auto').angle === first.angle) continue
      assert.ok(t > 5)
      const next = notes.find((n) => n.time >= t)!
      assert.ok(next.time - t <= 0.205 && next.time - t > 0.08)
      director.at(33, 'auto')
      assert.deepEqual(director.at(0, 'auto'), first)
      return t
    }
    assert.fail('A long phrase needs a second shot.')
  }
  assert.notEqual(firstCut(0.39), firstCut(0.53))
})

test('The overhead view retains both ends of the keyboard during the whole camera move', () => {
  const notes: PlayedNote[] = line([[21, 108]], 0.3, 14).map((n, i) => ({
    ...n,
    hand: i ? 'right' : 'left',
    finger: 5,
    release: 14,
  }))
  const director = new Director(prepare(notes).events)
  const [eye, look, fov] = cameras.intimate as [number[], number[], number, number]
  const camera = new PerspectiveCamera(fov, 16 / 9, 10, 6000)
  camera.position.set(eye[0], eye[1], eye[2])
  camera.lookAt(new Vector3(...look))
  camera.updateMatrixWorld()
  for (const t of [0, 3, 11, 14]) {
    const shot = director.at(t, 'auto')
    assert.equal(shot.angle, 'intimate')
    for (const x of [-611, 611])
      for (const z of [-150, 0]) {
        const screen = new Vector3(x, 0, z).project(camera)
        assert.ok(Math.abs(screen.x) * shot.scale < 0.99)
        assert.ok(Math.abs(screen.y) * shot.scale < 0.99)
      }
  }
})

test('A sustained bass stays in view through many attacks on the high keys', () => {
  const notes: PlayedNote[] = [
    ...line([21], 1, 22),
    ...line(Array(95).fill(108), 0.21, 0.15, 1, 0.4),
  ].map((n) => ({
    ...n,
    hand: n.track ? 'right' : 'left',
    finger: 5,
    release: n.time + n.duration,
  }))
  const film = new Director(prepare(notes).events)
  for (let t = 0; t <= 20; t += 0.34) assert.equal(film.at(t, 'auto').angle, 'intimate')
})

test('A hand that is on its way to a far key after a cut stays in the frame before the cut', () => {
  // The right hand repeats E4. The left hand plays G3 and then leaps to A0 just after the
  // first cut, at 8.3 s. Through the end of the first shot it is near the bottom of the keys.
  const right = line(Array(61).fill(64), 0.5, 0.3).filter((n) => n.time !== 5.5 && n.time !== 9)
  const left = line([55, 21], 3.5, 0.3, 1, 5.5)
  const notes: PlayedNote[] = [...right, ...left]
    .sort((a, b) => a.time - b.time)
    .map((n) => ({
      ...n,
      hand: n.track ? 'left' : 'right',
      finger: n.track ? 5 : 3,
      release: n.time + n.duration,
    }))
  const film = new Director(prepare(notes).events)
  for (let t = 6; t < 8.25; t += 0.1) {
    const shot = film.at(t, 'auto')
    // Only the overhead camera covers A0 (see `coverage` in director.ts).
    assert.equal(shot.angle, 'intimate', `t=${t.toFixed(1)} s`)
    const [eye, look, fov, roll] = cameras[shot.angle] as [number[], number[], number, number]
    const camera = new PerspectiveCamera(fov, 16 / 9, 10, 6000)
    camera.position.set(eye[0], eye[1], eye[2])
    camera.lookAt(new Vector3(...look))
    camera.rotateZ((roll * Math.PI) / 180)
    camera.updateMatrixWorld()
    for (const x of [-599.25, -11.75])
      for (const z of [-150, 0]) {
        const screen = new Vector3(x, 0, z).project(camera)
        assert.ok(Math.abs(screen.x) * shot.scale < 0.99)
        assert.ok(Math.abs(screen.y) * shot.scale < 0.99)
      }
  }
})

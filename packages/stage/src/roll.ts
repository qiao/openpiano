import { CanvasTexture, LinearFilter, Vector3 } from 'three'
import type { PerspectiveCamera } from 'three'
import { after, keys } from '@openpiano/motion'
import type { Strike } from '@openpiano/motion'

const palettes = {
  left: { edge: '#259dd6', body: '#69dbff', light: '#dcfbff' },
  right: { edge: '#df862b', body: '#ffc467', light: '#fff4c6' },
}
const preview = 3.2
const keyRear = -150.85
const blackHeight = 12.55
const width = 1920
const height = 1080

export function createRoll(camera: PerspectiveCamera, mobile: boolean) {
  const surface = document.createElement('canvas')
  surface.width = mobile ? 960 : width
  surface.height = mobile ? 540 : height
  const brush = surface.getContext('2d')!
  const scale = surface.width / width
  brush.scale(scale, scale)
  const texture = new CanvasTexture(surface)
  texture.minFilter = LinearFilter
  texture.generateMipmaps = false
  const project = (horizontal: number, elevation: number, depth: number) =>
    new Vector3(horizontal, elevation, depth).project(camera)
  const line = ((1 - project(0, 0, keyRear).y) * height) / 2
  const speed = line / preview
  const lanes = keys.map((key) => {
    const [low, high] = key.stem
    const elevation = key.black ? blackHeight : 0
    const position = (distance: number) =>
      ((1 + project(distance, elevation, keyRear).x) * width) / 2
    const center = position((low + high) / 2)
    const size = position(high) - position(low)
    return { center, size, black: key.black, octave: key.pitch % 12 === 0 }
  })
  const left = lanes[0].center - lanes[0].size / 2
  const right = lanes.at(-1)!.center + lanes.at(-1)!.size / 2
  const shade = brush.createLinearGradient(0, 0, 0, line)
  shade.addColorStop(0, 'rgba(4,6,11,0.95)')
  shade.addColorStop(0.7, 'rgba(6,10,17,0.89)')
  shade.addColorStop(1, 'rgba(9,11,17,0.8)')

  function bar(note: Strike, center: number, size: number, time: number) {
    const bottom = line - (note.time - time) * speed
    const top = bottom - Math.max(9, (note.release - note.time) * speed - 3)
    if (top >= line) return
    const colors = palettes[note.hand]
    const radius = Math.min(5, size / 3)
    const paint = brush.createLinearGradient(center - size / 2, 0, center + size / 2, 0)
    paint.addColorStop(0, colors.edge)
    paint.addColorStop(0.24, colors.body)
    paint.addColorStop(0.72, colors.body)
    paint.addColorStop(1, colors.edge)
    brush.globalAlpha = Math.min(1, bottom / 65) * (0.75 + note.velocity * 0.3)
    brush.shadowColor = colors.edge
    brush.shadowBlur = 12 * scale
    brush.fillStyle = paint
    brush.beginPath()
    brush.roundRect(center - size / 2, top, size, bottom - top, radius)
    brush.fill()
    brush.shadowBlur = 0
    brush.strokeStyle = colors.light
    brush.lineWidth = 1.15
    brush.stroke()
    brush.globalAlpha = 1
  }

  function contact(note: Strike, center: number, size: number, time: number) {
    const age = time - note.time
    const colors = palettes[note.hand]
    const energy = Math.exp(-age * 8) + 0.48 * Math.exp(-Math.max(0, time - note.release) * 16)
    const glow = brush.createRadialGradient(center, line, 0, center, line, 65)
    glow.addColorStop(0, colors.light)
    glow.addColorStop(0.2, colors.body)
    glow.addColorStop(1, colors.edge + '00')
    brush.globalAlpha = Math.min(1, energy)
    brush.fillStyle = glow
    brush.fillRect(center - 65, line - 65, 130, 130)
    const length = note.dark ? 114 : 157
    const streak = brush.createLinearGradient(0, line, 0, line + length)
    streak.addColorStop(0, colors.body)
    streak.addColorStop(1, colors.edge + '00')
    brush.fillStyle = streak
    brush.fillRect(center - size / 2, line, size, length)
    brush.fillStyle = colors.light
    brush.fillRect(center - size, line - 1.5, size * 2, 3)
    for (let index = 0; index < 16; index++) {
      const seed = (index * 37 + note.pitch * 11 + note.id * 7) % 97
      const phase = age / (0.35 + (seed % 8) * 0.068)
      if (phase >= 1) continue
      const horizontal = center + (seed - 48) * (0.18 + phase)
      const vertical = line - phase * (120 + (seed % 13) * 8) + 85 * phase * phase
      brush.globalAlpha = (1 - phase) ** 1.6
      brush.fillRect(horizontal, vertical, 1.3 + (seed % 2), 1.5 + (seed % 4))
    }
    brush.globalAlpha = 1
  }

  function draw(notes: Strike[][], time: number) {
    brush.clearRect(0, 0, width, height)
    brush.fillStyle = shade
    brush.fillRect(0, 0, width, line)
    brush.fillStyle = '#f9e5c315'
    for (const lane of lanes) {
      if (lane.octave) brush.fillRect(lane.center - lane.size / 2, 0, 1.5, line)
    }
    brush.fillStyle = '#f8e0ba85'
    brush.fillRect(left, line - 1.5, right - left, 1.5)
    brush.save()
    brush.beginPath()
    brush.rect(0, 0, width, line)
    brush.clip()
    for (const [index, track] of notes.entries()) {
      const lane = lanes[index]
      const stop = after(track, time + preview)
      for (let cursor = stop - 1; cursor >= 0; cursor--) {
        const note = track[cursor]
        if (note.release <= time) break
        bar(note, lane.center, lane.black ? 12 : 17, time)
      }
    }
    brush.restore()
    for (const [index, track] of notes.entries()) {
      const note = track[after(track, time) - 1]
      if (!note || time > note.release + 0.82) continue
      const lane = lanes[index]
      contact(note, lane.center, lane.size, time)
    }
    texture.needsUpdate = true
    return texture
  }

  return { draw, dispose: () => texture.dispose() }
}

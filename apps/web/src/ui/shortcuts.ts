import { labels } from '@openpiano/motion'
import type { View } from '@openpiano/motion'
import { formatPitch } from '@openpiano/score'
import type { PlayerController } from '../app/player'
import type { Chrome } from './chrome'
import { button, el, input } from './dom'
import type { Library } from './library'

export interface ShortcutDeps {
  player: PlayerController
  chrome: Chrome
  library: Library
  closePopovers: () => void
}

/** Bind keyboard shortcuts for playback, navigation, camera switching, and display modes. */
export function bindShortcuts({ player, chrome, library, closePopovers }: ShortcutDeps) {
  const keys = new Map<string, number>()
  for (const [letters, pitches] of [
    ['qwertyuiop', [60, 62, 64, 65, 67, 69, 71, 72, 74, 76]],
    ['asdfghjkl', [45, 47, 48, 50, 52, 53, 55, 57, 59]],
  ] as const) {
    const row = document.createElement('div')
    pitches.forEach((pitch, i) => {
      keys.set(letters[i], pitch)
      const key = document.createElement('kbd')
      key.dataset.pitch = String(pitch)
      const note = document.createElement('small')
      note.textContent = formatPitch(pitch)
      key.append(letters[i].toUpperCase(), note)
      row.append(key)
    })
    el('keyGuide').append(row)
  }
  button('live').onclick = () => {
    closePopovers()
    if (player.live) player.leaveLive()
    else void player.enterLive()
  }
  for (const surface of [player.canvas, el('keyGuide')]) {
    surface.addEventListener('pointerdown', (e) => {
      if (!player.live || e.button !== 0) return
      const key = e.target instanceof Element ? e.target.closest('kbd') : null
      const pitch = key ? Number(key.dataset.pitch) : player.stage?.keyAt(e.clientX, e.clientY)
      if (pitch === undefined) return
      e.preventDefault()
      surface.setPointerCapture(e.pointerId)
      player.press(e.pointerId, pitch)
    })
    // Implicit release on pointer-up or cancellation also covers dragging off the piano.
    surface.addEventListener('lostpointercapture', (e) => player.release(e.pointerId))
  }
  document.addEventListener('keyup', (e) => player.release(e.key.toLowerCase()))
  window.addEventListener('blur', () => player.release())
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) player.release()
  })
  document.addEventListener('keydown', (e) => {
    if (
      e.metaKey ||
      e.altKey ||
      e.ctrlKey ||
      e.isComposing ||
      document.querySelector('dialog[open]')
    )
      return
    chrome.show()
    if (player.live) {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('textarea,select,input:not([type=range]),[contenteditable]')
      )
        return
      const pitch = keys.get(e.key.toLowerCase())
      if (pitch !== undefined) {
        e.preventDefault()
        if (!e.repeat) player.press(e.key.toLowerCase(), pitch)
        return
      }
      if (e.key === 'Escape' && el('cameras').hidden) {
        player.leaveLive()
        return
      }
      if (!['c', 'm', 'escape'].includes(e.key.toLowerCase())) return
    }
    if (e.target instanceof HTMLInputElement && e.key !== ' ') return
    if (
      e.target instanceof HTMLButtonElement &&
      document.documentElement.dataset.focus === 'keyboard' &&
      e.target.matches(':focus-visible') &&
      (e.key === ' ' || e.key === 'Enter')
    ) {
      return
    }
    const key = e.key.toLowerCase()
    if (e.key === 'ArrowLeft') {
      if (chrome.isAgentMode) return
      player.seek(player.piano.time - 5)
      return
    }
    if (e.key === 'ArrowRight') {
      if (chrome.isAgentMode) return
      player.seek(player.piano.time + 5)
      return
    }
    if (e.repeat) return
    if (e.key === ' ') {
      if (chrome.isAgentMode && !chrome.isAudioHeld) return
      e.preventDefault()
      void player.toggle()
    } else if (e.key === 'Escape') {
      closePopovers()
      if (!document.fullscreenElement && chrome.isFullscreen) chrome.setFullscreen(false)
    } else if (e.key === 'Home') {
      if (chrome.isAgentMode) return
      player.seek(0)
    } else if (key === 'm') {
      button('mute').click()
    } else if (key === 'f') {
      button('full').click()
    } else if (key === 'w') {
      button('frame').click()
    } else if (key === 'h') {
      button('hands').click()
    } else if (key === 'l') {
      if (chrome.isAgentMode) return
      // The search field gets focus. The letter must not enter the search box.
      e.preventDefault()
      library.toggle()
    } else if (key === 'n') {
      if (chrome.isAgentMode) return
      player.step(1)
    } else if (key === 'p') {
      if (chrome.isAgentMode) return
      player.step(-1)
    } else if (key === 'c') {
      const all = Object.keys(labels) as View[]
      const next = all[(all.indexOf(player.view) + 1) % all.length]
      player.setView(next)
      // A small window hides the camera label in the bar; announce it via toast.
      if (el('cameras').hidden) chrome.notify('Camera: ' + labels[next], 1400)
    }
  })
}

export interface FileDropDeps {
  player: PlayerController
  chrome: Chrome
  detailsDialog: HTMLDialogElement
  movieDialog: HTMLDialogElement
}

/** Wire local MIDI file selection and drag-and-drop onto the window. */
export function bindFileDrop({ player, chrome, detailsDialog, movieDialog }: FileDropDeps) {
  const fileInput = input('file')
  const browse = () => {
    if (chrome.isAgentMode) return
    detailsDialog.close()
    fileInput.click()
  }
  button('open').onclick = browse
  document.querySelector<HTMLButtonElement>('[data-open]')!.onclick = browse
  fileInput.onchange = () => {
    const file = fileInput.files?.[0]
    fileInput.value = ''
    if (file && !chrome.isAgentMode) void player.load(file)
  }

  document.addEventListener('dragover', (event) => {
    event.preventDefault()
    if (!chrome.isAgentMode && !player.rendering && event.dataTransfer?.types.includes('Files')) {
      event.dataTransfer.dropEffect = 'copy'
      el('drop').hidden = false
    }
  })
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) el('drop').hidden = true
  })
  document.addEventListener('drop', (event) => {
    event.preventDefault()
    el('drop').hidden = true
    if (chrome.isAgentMode || player.rendering) return
    const files = event.dataTransfer?.files
    if (!files?.length) return
    if (files.length !== 1) return chrome.notify('Drop one MIDI file at a time.')
    detailsDialog.close()
    movieDialog.close()
    void player.load(files[0])
  })
}

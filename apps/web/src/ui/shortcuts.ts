import { labels } from '@openpiano/motion'
import type { View } from '@openpiano/motion'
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
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.altKey || e.ctrlKey || document.querySelector('dialog[open]')) return
    chrome.show()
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
    } else if (key === 'r') {
      player.toggleRoll()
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

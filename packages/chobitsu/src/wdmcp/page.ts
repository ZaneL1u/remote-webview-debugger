import Protocol from 'devtools-protocol'
import Page = Protocol.Page

export const cropCanvas = (
  source: HTMLCanvasElement,
  region: Page.Viewport,
): HTMLCanvasElement => {
  const scale = region.scale || 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(region.width * scale))
  canvas.height = Math.max(1, Math.round(region.height * scale))
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.drawImage(
      source,
      region.x,
      region.y,
      region.width,
      region.height,
      0,
      0,
      canvas.width,
      canvas.height,
    )
  }
  return canvas
}

type HistoryEntry = Page.NavigationEntry

type HistorySnapshot = {
  currentIndex: number
  entries: HistoryEntry[]
}

const STORAGE_KEY = '__WDMCP_HISTORY'
let installed = false
let nextEntryId = 1
let currentEntryId = 0
let entries: HistoryEntry[] = []
let onSameDocumentNavigation: ((url: string) => void) | undefined
let originalPushState: History['pushState'] | undefined
let originalReplaceState: History['replaceState'] | undefined
let pendingEntryId: number | undefined

export function installNavigationHistoryShim(
  onNavigation: (url: string) => void,
) {
  onSameDocumentNavigation = onNavigation
  ensureHistoryState()

  if (installed) {
    return
  }

  installed = true
  originalPushState = history.pushState
  originalReplaceState = history.replaceState

  history.pushState = function (state, unused, url) {
    originalPushState!.call(this, state, unused, url)
    pushCurrentEntry('link')
    notifySameDocumentNavigation()
  }

  history.replaceState = function (state, unused, url) {
    originalReplaceState!.call(this, state, unused, url)
    replaceCurrentEntry()
    notifySameDocumentNavigation()
  }

  addEventListener('popstate', () => {
    if (pendingEntryId !== undefined) {
      currentEntryId = pendingEntryId
      pendingEntryId = undefined
    } else {
      currentEntryId = findEntryForCurrentUrl(currentEntryId)
    }
    replaceCurrentEntry()
    notifySameDocumentNavigation()
  })

  addEventListener('hashchange', () => {
    if (pendingEntryId !== undefined) {
      return
    }
    pushCurrentEntry('link')
    notifySameDocumentNavigation()
  })
}

export function getNavigationHistorySnapshot(): HistorySnapshot {
  ensureHistoryState()
  return {
    currentIndex: getCurrentIndex(),
    entries: entries.slice(),
  }
}

export function navigateToHistoryEntry(entryId: number) {
  ensureHistoryState()
  const currentIndex = getCurrentIndex()
  const targetIndex = entries.findIndex(entry => entry.id === entryId)

  if (targetIndex === -1) {
    throw new Error(`Navigation history entry not found: ${entryId}`)
  }

  const delta = targetIndex - currentIndex
  if (delta === 0) {
    return
  }

  pendingEntryId = entryId
  history.go(delta)
}

function ensureHistoryState() {
  loadStoredHistory()

  if (!entries.length) {
    entries = [createEntry(0, 'typed')]
    currentEntryId = 0
    nextEntryId = 1
    storeHistory()
    return
  }

  const currentIndex = entries.findIndex(entry => entry.id === currentEntryId)
  if (currentIndex === -1) {
    currentEntryId = entries[entries.length - 1].id
  }

  const matchingIndex = findBestCurrentUrlIndex()
  if (matchingIndex === -1) {
    pushCurrentEntry('link')
  } else {
    currentEntryId = entries[matchingIndex].id
    replaceCurrentEntry()
  }
}

function pushCurrentEntry(transitionType: Page.TransitionType) {
  const currentIndex = getCurrentIndex()
  entries = entries.slice(0, currentIndex + 1)
  currentEntryId = nextEntryId++
  entries.push(createEntry(currentEntryId, transitionType))
  storeHistory()
}

function replaceCurrentEntry() {
  const currentIndex = getCurrentIndex()
  entries[currentIndex] = {
    ...entries[currentIndex],
    url: location.href,
    userTypedURL: location.href,
    title: document.title,
  }
  storeHistory()
}

function createEntry(
  id: number,
  transitionType: Page.TransitionType,
): HistoryEntry {
  return {
    id,
    url: location.href,
    userTypedURL: location.href,
    title: document.title,
    transitionType,
  }
}

function getCurrentIndex() {
  const index = entries.findIndex(entry => entry.id === currentEntryId)
  if (index !== -1) {
    return index
  }

  currentEntryId = entries.length ? entries[entries.length - 1].id : 0
  return entries.length ? entries.length - 1 : 0
}

function findEntryForCurrentUrl(fallbackEntryId: number) {
  const currentIndex = getCurrentIndex()

  if (entries[currentIndex] && entries[currentIndex].url === location.href) {
    return entries[currentIndex].id
  }

  const beforeIndex = entries
    .slice(0, currentIndex)
    .map((entry, index) => ({ entry, index }))
    .reverse()
    .find(item => item.entry.url === location.href)
  if (beforeIndex) {
    return beforeIndex.entry.id
  }

  const afterIndex = entries
    .slice(currentIndex + 1)
    .find(entry => entry.url === location.href)
  if (afterIndex) {
    return afterIndex.id
  }

  return fallbackEntryId
}

function findBestCurrentUrlIndex() {
  const currentIndex = entries.findIndex(entry => entry.id === currentEntryId)
  if (currentIndex !== -1 && entries[currentIndex].url === location.href) {
    return currentIndex
  }

  return entries.findIndex(entry => entry.url === location.href)
}

function notifySameDocumentNavigation() {
  if (onSameDocumentNavigation) {
    onSameDocumentNavigation(location.href)
  }
}

function loadStoredHistory() {
  const stored = readStoredHistory()
  if (!stored) {
    return
  }

  entries = stored.entries
  currentEntryId = stored.currentEntryId
  nextEntryId = Math.max(stored.nextEntryId, ...entries.map(entry => entry.id + 1))
}

function readStoredHistory():
  | { entries: HistoryEntry[]; currentEntryId: number; nextEntryId: number }
  | undefined {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return
    }

    const parsed = JSON.parse(raw)
    if (
      !Array.isArray(parsed.entries) ||
      typeof parsed.currentEntryId !== 'number' ||
      typeof parsed.nextEntryId !== 'number'
    ) {
      return
    }

    return {
      entries: parsed.entries.filter(isHistoryEntry),
      currentEntryId: parsed.currentEntryId,
      nextEntryId: parsed.nextEntryId,
    }
  } catch {
    return
  }
}

function storeHistory() {
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ entries, currentEntryId, nextEntryId }),
    )
  } catch {
    // Keep the in-memory copy when sessionStorage is unavailable.
  }
}

function isHistoryEntry(value: any): value is HistoryEntry {
  return (
    value &&
    typeof value.id === 'number' &&
    typeof value.url === 'string' &&
    typeof value.userTypedURL === 'string' &&
    typeof value.title === 'string' &&
    typeof value.transitionType === 'string'
  )
}

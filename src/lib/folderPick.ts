/** The folder the Browse button last handed back, per browser (in-app or native), to start the next picker there. */
const LAST_KEY = 'agent-board.folderPicker.last'

export function lastFolder(): string | undefined {
  try {
    return localStorage.getItem(LAST_KEY) || undefined
  } catch {
    return undefined
  }
}

export function rememberFolder(path: string) {
  try {
    localStorage.setItem(LAST_KEY, path)
  } catch {
    // Private mode or a full store: the next picker simply starts at home.
  }
}

/** The name of a folder: its last segment, on either separator. */
export function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? ''
}

/** The native folder dialog the desktop app offers its own page (desktop/app/preload.cjs), if this page has one. */
export type NativeFolderPicker = (start: string) => Promise<string | null>

declare global {
  interface Window {
    agentBoardDesktop?: { pickFolder: NativeFolderPicker }
  }
}

export function nativeFolderPicker(): NativeFolderPicker | undefined {
  if (typeof window === 'undefined') return undefined
  const bridge = window.agentBoardDesktop
  return bridge && typeof bridge.pickFolder === 'function' ? (start) => bridge.pickFolder(start) : undefined
}

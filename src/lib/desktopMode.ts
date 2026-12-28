declare global {
  interface Window {
    /** Set by the desktop app's preload in its remote mode: this board is a window onto a board on another machine. */
    agentBoardDesktopMode?: 'remote'
  }
}

/** Whether this page is shown in the desktop app's remote mode (see desktop/app/preload.cjs). */
export function isRemoteDesktop(): boolean {
  return typeof window !== 'undefined' && window.agentBoardDesktopMode === 'remote'
}

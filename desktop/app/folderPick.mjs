// The decisions behind the desktop app's native folder dialog, with no Electron import, so they can be tested
// on their own. main.mjs calls them from the `board:pick-folder` handler.

/**
 * What the native dialog answered, as the path it picked: null when it was cancelled or nothing was chosen.
 * @param {{ canceled: boolean, filePaths?: string[] }} result the answer of dialog.showOpenDialog
 * @returns {string | null}
 */
export function pickResult({ canceled, filePaths }) {
  if (canceled) return null
  return filePaths?.[0] || null
}

/** The origin of a URL, or null when it has none (a file or opaque URL, or one that does not parse). */
function originOf(/** @type {string} */ url) {
  try {
    const origin = new URL(url).origin
    return origin === 'null' ? null : origin
  } catch {
    return null
  }
}

/**
 * Whether the native dialog may open for a request: only in local mode (the app runs the board on this
 * machine, so the folder is on the board's machine), and only from the board's own origin.
 * @param {{ mode: string, senderUrl: string, boardUrl: string }} request
 * @returns {boolean}
 */
export function pickAllowed({ mode, senderUrl, boardUrl }) {
  if (mode !== 'local') return false
  const sender = originOf(senderUrl)
  return sender !== null && sender === originOf(boardUrl)
}

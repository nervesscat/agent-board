// The bridge the board's page gets from the desktop app. In local mode, the native folder dialog (main.mjs passes
// --agent-board-local; the main process checks the sender's origin and the mode again). In remote mode, one word
// that says so (--agent-board-remote), which the Settings page reads to explain the desktop app's own crash reports.
// CommonJS, because the window is sandboxed (a sandboxed preload runs CommonJS only).
const { contextBridge, ipcRenderer } = require('electron')

if (process.argv.includes('--agent-board-local')) {
  contextBridge.exposeInMainWorld('agentBoardDesktop', {
    /** Opens the native folder dialog, starting at `start` when it is a path; resolves to the picked path or null. */
    pickFolder: (start) => ipcRenderer.invoke('board:pick-folder', typeof start === 'string' ? start : ''),
  })
} else if (process.argv.includes('--agent-board-remote')) {
  contextBridge.exposeInMainWorld('agentBoardDesktopMode', 'remote')
}

// The one bridge the board's page gets from the desktop app: the native folder dialog. CommonJS, because the
// window is sandboxed (a sandboxed preload runs CommonJS only). It is offered only to a window created in local
// mode (main.mjs passes --agent-board-local); the main process checks the sender's origin and the mode again.
const { contextBridge, ipcRenderer } = require('electron')

if (process.argv.includes('--agent-board-local')) {
  contextBridge.exposeInMainWorld('agentBoardDesktop', {
    /** Opens the native folder dialog, starting at `start` when it is a path; resolves to the picked path or null. */
    pickFolder: (start) => ipcRenderer.invoke('board:pick-folder', typeof start === 'string' ? start : ''),
  })
}

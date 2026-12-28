// Stands in for Electron and for electron-updater's autoUpdater, so main.test.mjs can run app/main.mjs as it is,
// under Node, in a process of its own: `node --import stubElectron.mjs app/main.mjs`. main.mjs's imports of the
// two resolve to this file. The rest is real: the board's server process, the install through pkexec, the files.
//
// A quit goes as Electron's does: before-quit, then the window is asked, and one with unsaved text
// (will-prevent-unload, not prevented) ends it there; else the window closes and will-quit comes, which may hold it.
// A quit asked for inside will-quit is dropped.
//
// The test drives it over IPC: { quit: true }, { unsaved: 'cancel' | 'quit' | null } (the page has unsaved text,
// and what the person answers when asked) and { menu: id } (clicks that item of the window's menu).
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'

import electronUpdater from 'electron-updater'

/** @type {Record<string, string | undefined>} */
const env = process.env
// Taken out, so nothing the app starts sees them.
const { STUB_BINARY = '', STUB_RESOURCES = '', STUB_OFFER = '' } = env
for (const name of ['STUB_BINARY', 'STUB_RESOURCES', 'STUB_OFFER']) delete env[name]
process.execPath = STUB_BINARY
Object.assign(process, { resourcesPath: STUB_RESOURCES })

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'electron' || specifier === 'electron-updater'
      ? { url: import.meta.url, shortCircuit: true }
      : next(specifier, context),
})

/** @type {'cancel' | 'quit' | null} */
let unsaved = null
/** @type {any} */
let menu = null
/** @type {BrowserWindow | null} */
let open = null

const preventable = () => {
  const event = { prevented: false, preventDefault: () => void (event.prevented = true) }
  return event
}

class App extends EventEmitter {
  isPackaged = true
  getName = () => 'CrossBoard'
  getVersion = () => '0.2.0'
  getLocale = () => 'en'
  setPath() {}
  requestSingleInstanceLock = () => true
  releaseSingleInstanceLock() {}
  whenReady = async () => {}
  exit = (/** @type {number} */ code) => process.exit(code)
  inWillQuit = false
  quit() {
    if (this.inWillQuit) return
    setImmediate(() => {
      this.emit('before-quit', preventable())
      if (open && unsaved) {
        const event = preventable()
        open.webContents.emit('will-prevent-unload', event)
        if (!event.prevented) return
      }
      const closed = open
      open = null
      closed?.emit('closed')
      const event = preventable()
      this.inWillQuit = true
      setImmediate(() => (this.inWillQuit = false))
      this.emit('will-quit', event)
      if (!event.prevented) process.exit(0)
    })
  }
}
export const app = new App()

export class BrowserWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, reload() {} })
  constructor() {
    super()
    open = this
  }
  loadURL = async () => {}
  isDestroyed = () => open !== this
  isMinimized = () => false
  show() {}
  hide() {}
  focus() {}
}
export class Tray extends EventEmitter {
  setToolTip() {}
  setContextMenu() {}
  isDestroyed = () => false
}
export class Notification extends EventEmitter {
  static isSupported = () => false
}
export const Menu = {
  buildFromTemplate: (/** @type {any[]} */ items) => items,
  setApplicationMenu: (/** @type {any[]} */ items) => void (menu = items),
}
export const dialog = {
  showMessageBoxSync: () => (unsaved === 'cancel' ? 1 : 0),
  showMessageBox: async () => ({ response: 1 }),
}
export const ipcMain = { handle() {} }
export const nativeImage = { createFromPath: () => ({ resize: () => null }) }
export const powerMonitor = new EventEmitter()
export const session = {
  defaultSession: { cookies: Object.assign(new EventEmitter(), { get: async () => [] }) },
}
export const shell = { openPath: async () => '', openExternal: async () => {} }

/** Offers STUB_OFFER, a downloaded package; an AppImage is put in place of APPIMAGE as electron-updater does. */
class AutoUpdater extends EventEmitter {
  setFeedURL() {}
  checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.3.0', files: [] } })
  downloadUpdate = async () => [STUB_OFFER]
  spawnLog(/** @type {string} */ _image, /** @type {string[]} */ _args, /** @type {any} */ _env) {}
  install() {
    const old = env.APPIMAGE ?? ''
    const next = path.join(path.dirname(old), path.basename(STUB_OFFER))
    fs.unlinkSync(old)
    fs.renameSync(STUB_OFFER, next)
    this.emit('appimage-filename-updated', next)
    this.spawnLog(next, [], { ...env })
    return true
  }
}
const { DebUpdater, RpmUpdater, PacmanUpdater } = electronUpdater
export default { DebUpdater, RpmUpdater, PacmanUpdater, autoUpdater: new AutoUpdater() }

process.on('message', (/** @type {any} */ message) => {
  if ('unsaved' in message) unsaved = message.unsaved
  if (message.menu) menu[0].submenu.find((/** @type {any} */ item) => item.id === message.menu).click()
  if (message.quit) app.quit()
})
// The test's channel does not keep the app running: as Electron, it runs until it quits, or until the test is gone.
process.channel?.unref()
setInterval(() => {}, 60_000)
process.on('disconnect', () => process.exit())

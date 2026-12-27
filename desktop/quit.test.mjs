import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// main.mjs starts Electron when it loads, so its quit order is checked on its source, as strings.test.mjs does.
const here = path.dirname(fileURLToPath(import.meta.url))
const source = fs.readFileSync(path.join(here, 'app', 'main.mjs'), 'utf8')

/** The text of one `app.on(name, ...)` handler, from its registration to its closing line. */
const appHandler = (/** @type {string} */ name) => {
  const start = source.indexOf(`app.on('${name}'`)
  expect(start, name).toBeGreaterThan(-1)
  return source.slice(start, source.indexOf('\n  })', start))
}

describe('quitting the desktop app', () => {
  it('stops the board only in will-quit, after every window has let the quit go on', () => {
    expect(appHandler('before-quit')).not.toMatch(/stopServer\(\)|updates\?\.stop\(\)/)
    expect(appHandler('will-quit')).toMatch(/stopServer\(\)/)
  })

  it('asks on a quit that a page with unsaved text cancels, and keeps the app when Cancel is chosen', () => {
    const start = source.indexOf("win.webContents.on('will-prevent-unload'")
    expect(start).toBeGreaterThan(-1)
    const handler = source.slice(start, source.indexOf('\n  })', start))
    expect(handler).toMatch(/if \(!quitting/)
    expect(handler).toMatch(/dialog\.showMessageBoxSync\(/)
    expect(handler).toMatch(/if \(response === 0\) event\.preventDefault\(\)/)
    expect(handler).toMatch(/else quitting = false/)
  })

  it('quits only after the close event when closing the window ends the app, as Electron drops a quit inside it', () => {
    const start = source.indexOf('async function closeWindow()')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, source.indexOf('\n}', start))
    expect(body).toMatch(/setImmediate\(\(\) => app\.quit\(\)\)/)
  })
})

import { afterEach, describe, expect, it } from 'vitest'

import { isRemoteDesktop } from './desktopMode'

describe('isRemoteDesktop', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('is false outside the desktop app, and false in its local mode', () => {
    expect(isRemoteDesktop()).toBe(false)
    ;(globalThis as { window?: unknown }).window = {}
    expect(isRemoteDesktop()).toBe(false)
  })

  it('is true only in the remote mode the preload reports', () => {
    ;(globalThis as { window?: unknown }).window = { agentBoardDesktopMode: 'remote' }
    expect(isRemoteDesktop()).toBe(true)
  })
})

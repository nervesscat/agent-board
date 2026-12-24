import { describe, expect, it } from 'vitest'

import { setupFromElsewhere } from './devEntrance'

// `vite dev` runs the board in a worker that sees every request from loopback, so the peer the entrance sees is the
// only one that tells a machine on the network apart. Setup is done on the host (authApi.ts hostOnly).
describe('setup of the board, asked for from another machine under vite dev', () => {
  it('is refused for a machine that is not this one, on both setup endpoints', () => {
    expect(setupFromElsewhere('192.168.1.20', '/api/auth/setup/options')).toBe(true)
    expect(setupFromElsewhere('::ffff:10.0.0.7', '/api/auth/setup/verify')).toBe(true)
  })

  it('is refused however a letter of the path is written, as the board routes it', () => {
    expect(setupFromElsewhere('192.168.1.20', '/api/auth/setup/%6Fptions')).toBe(true)
    expect(setupFromElsewhere('192.168.1.20', '/api/%61uth/setup/options')).toBe(true)
    expect(setupFromElsewhere('192.168.1.20', '/api/auth/setup/%76erify')).toBe(true)
  })

  it('is left to the board for this machine, and for every other path', () => {
    expect(setupFromElsewhere('127.0.0.1', '/api/auth/setup/options')).toBe(false)
    expect(setupFromElsewhere('::1', '/api/auth/setup/verify')).toBe(false)
    expect(setupFromElsewhere('192.168.1.20', '/api/auth/login/options')).toBe(false)
    expect(setupFromElsewhere('192.168.1.20', '/api/projects')).toBe(false)
  })
})

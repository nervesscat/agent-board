import { describe, expect, it } from 'vitest'

import { draftHref, previewOpenLinks } from './previewLinks'

const run = {
  url: 'http://127.0.0.1:47101',
  proxyUrl: 'http://localhost:47100/p/3/9/',
  remoteUrl: 'https://devbox.example-tailnet.ts.net/p/3/9/',
}

describe('the link a running preview is opened by', () => {
  it('on this machine: the loopback URL, with the proxied path beside it', () => {
    expect(previewOpenLinks(run, true)).toEqual({
      open: 'http://127.0.0.1:47101',
      through: 'http://localhost:47100/p/3/9/',
    })
  })

  it('on the tailnet name: the proxied path alone, relative to that origin', () => {
    expect(previewOpenLinks(run, false)).toEqual({ open: '/p/3/9/', through: null })
  })

  it('falls back to what it has when a link is missing', () => {
    expect(previewOpenLinks({ url: null, proxyUrl: 'http://localhost:47100/p/3/9/' }, true)).toEqual({
      open: 'http://localhost:47100/p/3/9/',
      through: 'http://localhost:47100/p/3/9/',
    })
    expect(previewOpenLinks({ url: null }, false)).toEqual({ open: null, through: null })
  })
})

describe('where a UI draft is opened', () => {
  const running = { ...run, status: 'running' }

  it('is the page the agent named, in the preview that runs', () => {
    expect(draftHref(running, null, '/projects/1?tab=a#b', true)).toBe(
      'http://127.0.0.1:47101/projects/1?tab=a#b',
    )
    expect(draftHref(running, null, '/projects/1', false)).toBe('/p/3/9/projects/1')
    expect(draftHref(running, null, '', true)).toBe('http://127.0.0.1:47101/')
  })

  it('takes only the page of an address on this machine, whose port changes with every start', () => {
    expect(draftHref(running, null, 'http://localhost:49999/projects/1?x=1', true)).toBe(
      'http://127.0.0.1:47101/projects/1?x=1',
    )
    expect(draftHref(running, null, 'https://example.com/a', true)).toBe('https://example.com/a')
  })

  it('is the preview itself for an address nobody can read', () => {
    expect(draftHref(running, null, 'http://localhost:<port>/x', true)).toBe('http://127.0.0.1:47101')
  })

  it('is a given link when the board runs none, and nothing while none is there', () => {
    expect(draftHref(null, 'http://localhost:3000/', '/x', true)).toBe('http://localhost:3000/x')
    expect(draftHref({ ...run, status: 'stopped' }, 'http://localhost:3000', '/x', true)).toBeNull()
    expect(draftHref(null, null, '/x', true)).toBeNull()
  })
})

import { afterEach, describe, expect, it } from 'vitest'

import { devFetchDest, useAppBase } from './previewPaths'

afterEach(() => useAppBase('/'))

describe('the dev server hands the board its own paths, not Vite files', () => {
  it("keeps a preview's script, style, image and font requests off Vite's static files", () => {
    // Nitro's dev middleware sends these to Vite (a 404 for /p/... files) unless the board's dest says it answers them.
    expect(devFetchDest('/p/7/7/a.js', 'script')).toBe('document')
    expect(devFetchDest('/p/7/7/a.css?v=2', 'style')).toBe('document')
    expect(devFetchDest('/p/7/7/a.svg', 'image')).toBe('document')
    expect(devFetchDest('/p/7/7/a.woff2', 'font')).toBe('document')
    expect(devFetchDest('/p/7/7/a.js', undefined)).toBe('document')
  })

  it('keeps the API as it was: an empty dest, whatever the browser asked for', () => {
    expect(devFetchDest('/api/uploads/3', 'image')).toBe('empty')
    expect(devFetchDest('/api/uploads/3?x=1', undefined)).toBe('empty')
  })

  it("leaves the page's own dev files and the app's own preview paths to Vite", () => {
    expect(devFetchDest('/src/app.tsx', 'script')).toBe('script')
    expect(devFetchDest('/@vite/client', 'script')).toBe('script')
    // A preview of the board itself: its paths under its base are its own app's, so Vite serves them.
    useAppBase('/p/1/2/')
    expect(devFetchDest('/p/1/2/assets/a.js', 'script')).toBe('script')
  })
})

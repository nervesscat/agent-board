import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fileUrl, loadPicture, pictureUrl } from './pictures'

describe('the address of a file', () => {
  it('is the one written, on the board itself', () => {
    expect(fileUrl('/api/uploads/12', '/')).toBe('/api/uploads/12')
    expect(pictureUrl('/api/uploads/12', 'small', '/')).toBe('/api/uploads/12?size=small')
  })
  it("is under the preview's own path in a preview", () => {
    expect(fileUrl('/api/uploads/12', '/p/3/4/')).toBe('/p/3/4/api/uploads/12')
    expect(pictureUrl('/api/uploads/12', 'screen', '/p/3/4/')).toBe('/p/3/4/api/uploads/12?size=screen')
  })
  it('is left alone when it is not one of the board', () => {
    for (const src of ['https://example.com/a.png', 'blob:http://localhost/1', '/favicon.svg', ''])
      for (const url of [fileUrl(src, '/p/3/4/'), pictureUrl(src, 'small', '/p/3/4/')]) expect(url).toBe(src)
  })
})

/** Stands in for the browser's Image: a download that ends when the test says so, or when `src` is emptied. */
class FakeImage {
  static made: FakeImage[] = []
  onload?: () => void
  onerror?: () => void
  fetchPriority = 'auto'
  complete = false
  src = ''
  constructor() {
    FakeImage.made.push(this)
  }
  finish() {
    this.complete = true
    this.onload?.()
  }
}

describe('a picture loaded off the page', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeImage.made = []
    vi.stubGlobal('Image', FakeImage)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('is one download for all who ask, and goes on while one of them needs it', () => {
    const ahead = loadPicture('/a', 'low')
    const opened = loadPicture('/a')
    expect(FakeImage.made).toHaveLength(1)
    ahead.release()
    ahead.release()
    vi.runAllTimers()
    expect(FakeImage.made[0]!.src).toBe('/a')
    opened.release()
    vi.runAllTimers()
    expect(FakeImage.made[0]!.src).toBe('')
  })

  it('is kept when the next one to need it asks right after', async () => {
    const ahead = loadPicture('/b', 'low')
    ahead.release()
    const opened = loadPicture('/b')
    vi.runAllTimers()
    expect(FakeImage.made).toHaveLength(1)
    FakeImage.made[0]!.finish()
    await expect(opened.done).resolves.toBe(FakeImage.made[0])
    opened.release()
    vi.runAllTimers()
    // Whole, it is not taken away from what draws it.
    expect(FakeImage.made[0]!.src).toBe('/b')
  })

  it('is asked for again after it failed', async () => {
    const first = loadPicture('/c')
    FakeImage.made[0]!.onerror!()
    await expect(first.done).rejects.toThrow()
    first.release()
    loadPicture('/c')
    expect(FakeImage.made).toHaveLength(2)
  })
})

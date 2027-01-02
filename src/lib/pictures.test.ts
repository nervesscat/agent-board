import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { boardPage, fileUrl, giveUp, loadPicture, onceGone, pictureUrl } from './pictures'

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

describe('a page of the board a text links to', () => {
  const at = 'http://localhost:47100'
  it('is one written as its path, or with the address of the board', () => {
    for (const page of [
      '/projects/1/features/12#post-3',
      '/projects/1,2/prs?filter=me',
      '/settings#stages',
      '/daily',
      '/',
    ])
      for (const href of [page, `${at}${page}`]) expect(boardPage(href, '/', at)).toBe(page)
  })
  it("is under the preview's own path in a preview", () => {
    expect(boardPage('/projects/1/prs', '/p/3/4/', at)).toBe('/p/3/4/projects/1/prs')
    expect(boardPage(`${at}/p/3/4/projects/1/prs`, '/p/3/4/', at)).toBe('/p/3/4/projects/1/prs')
    // The board's own, from inside the preview, is another board.
    expect(boardPage(`${at}/projects/1/prs`, '/p/3/4/', at)).toBeUndefined()
  })
  it('is not a file, nor an address anywhere else', () => {
    for (const href of [
      '/api/uploads/12',
      'https://example.com/projects/1',
      `${at}.example.com/projects/1`,
      '//example.com/projects/1',
      'projects/1',
      'mailto:a@example.com',
    ])
      expect(boardPage(href, '/', at)).toBeUndefined()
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

  it('starts anew once given up, for the one who asks and for the pictures of the page', async () => {
    const onPage = (src: string, complete = false) => {
      const at = new Map([['src', src]])
      return {
        complete,
        isConnected: true,
        getAttribute: (name: string) => at.get(name) ?? null,
        hasAttribute: (name: string) => at.has(name),
        removeAttribute: vi.fn((name: string) => void at.delete(name)),
        set src(url: string) {
          at.set('src', url)
        },
      }
    }
    const [waiting, here, other] = [onPage('/d'), onPage('/d', true), onPage('/e')]
    vi.stubGlobal('document', { images: [waiting, here, other] })
    const ahead = loadPicture('/d', 'low')
    const given = giveUp('/d')
    expect(FakeImage.made[0]!.src).toBe('')
    expect(waiting.hasAttribute('src')).toBe(false)
    await vi.runAllTimersAsync()
    await given
    expect(waiting.getAttribute('src')).toBe('/d')
    for (const img of [here, other]) expect(img.removeAttribute).not.toHaveBeenCalled()
    const again = loadPicture('/d')
    expect(FakeImage.made).toHaveLength(2)
    // The one who had asked first lets go late: the new download is not theirs to stop.
    ahead.release()
    await vi.runAllTimersAsync()
    FakeImage.made[1]!.finish()
    await expect(again.done).resolves.toBe(FakeImage.made[1])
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

describe('a download stopped with its element', () => {
  const stopped = async (isConnected: boolean) => {
    const stop = vi.fn()
    const el = { isConnected: true }
    onceGone(el, stop)
    // React takes the element off the page in the same turn as it takes its ref away.
    el.isConnected = isConnected
    await Promise.resolve()
    return stop.mock.calls.length
  }

  it('stops once the element has left the page', async () => expect(await stopped(false)).toBe(1))

  it('goes on while the element stays, its ref only taken away and given back', async () =>
    expect(await stopped(true)).toBe(0))
})

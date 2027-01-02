import type { PictureSize } from '#/lib/pictureSizes'

/** A file of the board, as its API and the texts people write name it. */
const UPLOAD = /^\/api\/uploads\/\d+$/

/** Where this build serves: `/`, or a preview's path on the board's origin. */
const BASE: string = import.meta.env?.BASE_URL ?? '/'

/**
 * The address of a page of this board that a link in a text leads to, written as its path or as the board's whole
 * address: under the board's own base, which a preview has. Undefined for any other link, such as a file's.
 */
export function boardPage(href: string, base = BASE, origin = globalThis.location?.origin) {
  const own = origin && href.startsWith(origin + base) ? href.slice((origin + base).length - 1) : href
  return /^\/(projects\/|(settings|agents|daily)?($|[?#]))/.test(own) ? base + own.slice(1) : undefined
}

/**
 * The address to load a file from. A preview is served under a path of its own, and a browser asks for an
 * `<img>` or a link at the address as written: without that path a preview would show the board's own files.
 */
export const fileUrl = (src: string, base = BASE) => (UPLOAD.test(src) ? `${base}${src.slice(1)}` : src)

/** The address of a smaller copy of a picture; a picture that is not one of the board's files has none. */
export const pictureUrl = (src: string, size: PictureSize, base = BASE) =>
  UPLOAD.test(src) ? `${fileUrl(src, base)}?size=${size}` : src

/**
 * Stops a picture's download. Taking an `<img>` off the page does not: the browser goes on with it, and it
 * holds one of its few connections from what the next page asks for.
 */
export function dropDownload(img: HTMLImageElement) {
  if (!img.complete) img.src = ''
}

/**
 * Stops what an element loads once it has left the page, from the cleanup of its ref or effect. Where React runs in
 * development (the board itself does: `pnpm start`), it takes every ref and effect away once and gives it back while
 * the element stays: what was stopped then would never load, every picture not seen before among it.
 */
export function onceGone(el: Pick<Element, 'isConnected'>, stop: () => void) {
  queueMicrotask(() => {
    if (!el.isConnected) stop()
  })
}

/** How long the browser gets to let go of a download it was told to stop. */
const LET_GO_MS = 50

/**
 * Gives up every download of `url` that is still on its way, so that the next one to ask starts a new one. A
 * browser joins a second request for a picture to the first, and goes on with that one until nothing on the page
 * wants it: beside one that stands still, asking again gets the same silence. The pictures of the page that were
 * waiting for it ask again once this is done.
 */
export async function giveUp(url: string): Promise<void> {
  const load = loads.get(url)
  if (load && !load.img.complete) {
    loads.delete(url)
    dropDownload(load.img)
  }
  const waiting = [...document.images].filter((img) => !img.complete && img.getAttribute('src') === url)
  for (const img of waiting) img.removeAttribute('src')
  await new Promise((resolve) => setTimeout(resolve, LET_GO_MS))
  // One taken off the page meanwhile, or given another picture, is left as it is.
  for (const img of waiting) if (img.isConnected && !img.hasAttribute('src')) img.src = url
}

export interface PictureLoad {
  /** Resolves once the picture can be drawn at once; rejects when it cannot be loaded. */
  done: Promise<HTMLImageElement>
  /** This caller needs it no longer; the download stops when nobody else does. */
  release: () => void
}

const loads = new Map<string, { img: HTMLImageElement; done: Promise<HTMLImageElement>; users: number }>()

/**
 * Loads a picture off the page. Two that ask for the same one share the download, so a picture loaded ahead
 * and then opened goes on from where it was; the last to let go of an unfinished one stops it.
 */
export function loadPicture(url: string, priority: 'auto' | 'low' = 'auto'): PictureLoad {
  let load = loads.get(url)
  if (!load) {
    const img = new Image()
    const done = new Promise<HTMLImageElement>((resolve, reject) => {
      img.onload = () => resolve(img)
      img.onerror = () => {
        if (loads.get(url)?.img === img) loads.delete(url)
        reject(new Error('the picture did not load'))
      }
    })
    // Nobody may be waiting for a picture loaded ahead: its failure is told to whoever opens it.
    done.catch(() => {})
    img.fetchPriority = priority
    img.src = url
    load = { img, done, users: 0 }
    loads.set(url, load)
  }
  const held = load
  held.users++
  let released = false
  return {
    done: held.done,
    release: () => {
      if (released) return
      released = true
      held.users--
      // After what is being drawn now has asked for its own: the picture stepped to may be this one.
      setTimeout(() => {
        if (held.users > 0 || loads.get(url) !== held) return
        loads.delete(url)
        dropDownload(held.img)
      })
    },
  }
}

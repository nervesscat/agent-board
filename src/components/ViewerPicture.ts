import { type CSSProperties, useEffect, useRef, useState } from 'react'

import type { GalleryItem } from '#/components/Gallery'
import { SLOW_LOAD_MS } from '#/components/LoadProblem'
import { viewKind } from '#/lib/fileKinds'
import { PICTURE_SIDES } from '#/lib/pictureSizes'
import { type PictureLoad, fileUrl, giveUp, loadPicture, pictureUrl } from '#/lib/pictures'
import { useDelayedFlag } from '#/lib/useDelayedFlag'

/** What the viewer draws of a picture now, and how far its load is. */
export interface ViewerPicture {
  /** The best version here so far; the small one while none is. */
  src: string
  /** Something of the picture is on the screen. */
  shown: boolean
  /** A better version is on its way, and has been for a moment. */
  loading: boolean
  /** It has been on its way for long. */
  slow: boolean
  failed: boolean
  /** The box the picture takes, fitted to the space there is: known before the picture is, where its size is. */
  fit: CSSProperties
  retry: () => void
}

/** A box of the picture's shape, as large as the viewer's space allows and no larger than the picture. */
const fitted = (width: number, height: number, most: number | null): CSSProperties => ({
  width: `min(100cqw, ${(100 * width) / height}cqh${most ? `, ${most}px` : ''})`,
  aspectRatio: `${width} / ${height}`,
})

/**
 * A picture of the viewer: its small copy first, which the page usually has already, then the copy for the
 * screen, then the file itself once it is zoomed (`full`). Each replaces the last when it is ready to be
 * drawn, so the picture never goes away in between. What is still loading when the viewer moves on is dropped.
 */
export function useViewerPicture(item: GalleryItem, full: boolean, onReady: () => void): ViewerPicture {
  const small = pictureUrl(item.src, 'small')
  const wanted = full ? fileUrl(item.src) : pictureUrl(item.src, 'screen')
  const [here, setHere] = useState<{ url: string; width: number; height: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const asked = useRef(attempt)
  const ready = useRef(onReady)
  const best = useRef(here)
  useEffect(() => {
    ready.current = onReady
    best.current = here
  })
  useEffect(() => {
    if (best.current?.url === wanted) return
    let on = true
    const held: PictureLoad[] = []
    const load = async (url: string) => {
      const picture = loadPicture(url)
      held.push(picture)
      const { naturalWidth: width, naturalHeight: height } = await picture.done
      if (on) setHere({ url, width, height })
    }
    setFailed(false)
    const run = async () => {
      if (asked.current !== attempt) {
        asked.current = attempt
        await Promise.all([giveUp(small), giveUp(wanted)])
        if (!on) return
      }
      // The small copy failing is not the end: the one after it may load.
      if (!best.current && small !== wanted) await load(small).catch(() => {})
      if (on) await load(wanted)
      if (on) ready.current()
    }
    run().catch(() => on && setFailed(true))
    return () => {
      on = false
      for (const picture of held) picture.release()
    }
  }, [small, wanted, attempt])

  const coming = !failed && here?.url !== wanted
  // A small copy at its largest says the shape, not how large the picture is.
  const cut = here?.url === small && Math.max(here.width, here.height) >= PICTURE_SIDES.small
  return {
    src: here?.url ?? small,
    shown: here !== null,
    loading: useDelayedFlag(coming),
    slow: useDelayedFlag(coming, SLOW_LOAD_MS, attempt),
    failed,
    fit:
      item.width && item.height
        ? fitted(item.width, item.height, item.width)
        : here?.width && here.height
          ? fitted(here.width, here.height, cut ? null : here.width)
          : fitted(4, 3, 800),
    retry: () => setAttempt((n) => n + 1),
  }
}

/**
 * Loads the pictures beside the one shown, the next one first, once that one is here (`ready`): one at a time
 * and behind everything else, so they never slow it down. Moving on drops what is not needed there.
 */
export function useNeighbours(items: GalleryItem[], index: number | null, ready: boolean) {
  const beside = (by: number) =>
    index === null ? undefined : items[(index + by + items.length) % items.length]
  const urls = [beside(1), beside(-1)]
    .filter((i): i is GalleryItem => i !== undefined && items.length > 1 && viewKind(i) === 'image')
    .flatMap((i) => [pictureUrl(i.src, 'small'), pictureUrl(i.src, 'screen')])
  const list = [...new Set(urls)].join('\n')
  useEffect(() => {
    if (!ready || !list) return
    let on = true
    const held: PictureLoad[] = []
    const run = async () => {
      for (const url of list.split('\n')) {
        if (!on) return
        const picture = loadPicture(url, 'low')
        held.push(picture)
        await picture.done.catch(() => {})
      }
    }
    void run()
    return () => {
      on = false
      for (const picture of held) picture.release()
    }
  }, [ready, list])
}

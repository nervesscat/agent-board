import { ImageOff } from 'lucide-react'
import { type CSSProperties, useCallback, useState } from 'react'

import { RetryButton, SLOW_LOAD_MS } from '#/components/LoadProblem'
import { Skeleton } from '#/components/ui/skeleton'
import type { PictureSize } from '#/lib/pictureSizes'
import { dropDownload, giveUp, onceGone, pictureUrl } from '#/lib/pictures'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { cn } from 'cn'

export interface PictureState {
  url: string
  /** Changes with each new try of one that failed: a fresh element takes its place. */
  attempt: number
  settled: boolean
  failed: boolean
  /** Failed, or on the screen and still not here after a while. */
  stuck: boolean
  retry: () => void
  settle: (failed: boolean) => void
  /** The picture is on the screen: from here on, its load counts as slow or not. */
  near: () => void
}

/**
 * The state of one picture of the page: the small copy unless another size is asked for. Its owner draws it
 * with `ImageWithPlaceholder` and, outside the link that opens it, `PictureRetry`.
 */
export function usePictureState(src: string, size: PictureSize = 'small'): PictureState {
  const url = pictureUrl(src, size)
  const fresh = { url, attempt: 0, asked: 0, settled: false, failed: false, near: false }
  const [state, setState] = useState(fresh)
  // Another picture in the same place starts afresh.
  const now = state.url === url ? state : { ...fresh, near: state.near }
  if (now !== state) setState(now)
  const slow = useDelayedFlag(now.near && !now.settled, SLOW_LOAD_MS, now.asked)
  return {
    url,
    attempt: now.attempt,
    settled: now.settled,
    failed: now.failed,
    stuck: now.failed || slow,
    retry: () => {
      setState((s) => ({
        ...s,
        attempt: s.attempt + (s.failed ? 1 : 0),
        asked: s.asked + 1,
        settled: false,
        failed: false,
      }))
      // One that stands still is given up, and the picture on the page asks again.
      if (!now.failed) void giveUp(url)
    },
    settle: useCallback((failed: boolean) => setState((s) => ({ ...s, settled: true, failed })), []),
    near: useCallback(() => setState((s) => (s.near ? s : { ...s, near: true })), []),
  }
}

/** The button to load a picture again, over its place on the page; nothing while it is not needed. */
export const PictureRetry = ({ picture }: { picture: PictureState }) =>
  picture.stuck ? <RetryButton onRetry={picture.retry} className="absolute inset-0 m-auto shadow-sm" /> : null

/**
 * A thumbnail with a skeleton behind it until it has loaded, and a mark in its place when it did not. The
 * skeleton fills the nearest `relative` ancestor; `loadingClassName` gives the picture a size while it has
 * none yet (a tile whose parent already sets the size, or a picture of a known shape, needs none). Leaving the
 * page stops its download.
 */
export function ImageWithPlaceholder({
  picture,
  alt,
  className,
  loadingClassName,
  style,
}: {
  picture: PictureState
  alt: string
  className?: string
  loadingClassName?: string
  style?: CSSProperties
}) {
  const { settle, near } = picture
  const slow = useDelayedFlag(!picture.settled)
  // A picture that was cached may be done before React attached onLoad.
  const ref = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img) return
      if (img.complete) settle(img.naturalWidth === 0)
      const io = new IntersectionObserver(([e]) => e?.isIntersecting && near())
      io.observe(img)
      return () => {
        io.disconnect()
        onceGone(img, () => dropDownload(img))
      }
    },
    [settle, near],
  )
  return (
    <>
      {slow && <Skeleton aria-hidden className="absolute inset-0 rounded-none" />}
      <img
        key={picture.attempt}
        ref={ref}
        src={picture.url}
        alt={alt}
        style={style}
        className={cn(
          className,
          (!picture.settled || picture.failed) && loadingClassName,
          picture.failed && 'invisible',
        )}
        loading="lazy"
        onLoad={() => settle(false)}
        onError={() => settle(true)}
      />
      {picture.failed && (
        <span className="absolute inset-0 flex items-start justify-center rounded-[inherit] bg-muted pt-3 text-muted-foreground">
          <ImageOff aria-hidden className="size-5" />
        </span>
      )}
    </>
  )
}

import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useRouterState } from '@tanstack/react-router'
import {
  AudioLines,
  ChevronLeftIcon,
  MinusIcon,
  PlusIcon,
  ChevronRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  XIcon,
} from 'lucide-react'
import { type PointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CopyImageButton } from '#/components/CopyImage'
import { Loading, LoadingBar, SkeletonText } from '#/components/Loading'
import { LoadProblem, SLOW_LOAD_MS } from '#/components/LoadProblem'
import { TextFile } from '#/components/TextFile'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { useNeighbours, useViewerPicture } from '#/components/ViewerPicture'
import { viewKind } from '#/lib/fileKinds'
import { formatNumber } from '#/lib/format'
import { dropDownload, fileUrl, onceGone } from '#/lib/pictures'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { cn } from '#/lib/utils'
import { useWindow } from '#/lib/windows'
import { textOf } from '#/lib/fileText'
import { scrollByKey } from '#/lib/scrollKeys'
import { withoutTerminalCodes } from '#/lib/terminalCodes'

/**
 * Anything on the page marked with `data-gallery-src` opens in a full-screen viewer on click, and the
 * arrows step through every such item on the page in reading order. Items with a
 * `data-gallery-group` only step through their own group (files not posted yet stay apart from the
 * posted ones). Modified clicks (ctrl, middle) keep their normal browser behaviour.
 */
export interface GalleryItem {
  src: string
  name: string
  mime: string
  /** The notes an annotated picture carries, in the order its marks are numbered. */
  notes?: string[]
  /** How large the picture is, where it is known: its place is kept while it loads. */
  width?: number
  height?: number
}

/** Props that make an element open the gallery. */
export function galleryItem(item: GalleryItem, group?: string) {
  return {
    'data-gallery-src': item.src,
    'data-gallery-name': item.name,
    'data-gallery-mime': item.mime,
    'data-gallery-group': group,
    ...(item.notes?.length ? { 'data-gallery-notes': JSON.stringify(item.notes) } : {}),
    ...(item.width && item.height ? { 'data-gallery-size': `${item.width}x${item.height}` } : {}),
  }
}

/** The files the viewer steps through. */
interface Steps {
  /** `counted`: every file before it is here, so its number is right. */
  items: (GalleryItem & { counted: boolean })[]
  /** Every file is here: the total is right, and the last one is followed by the first. */
  whole: boolean
}

/** The files on the page now. Posts that wait to be drawn (GrowingList) may have more, where they wait. */
function collect(group: string): Steps {
  const seen = new Set<string>()
  const items: Steps['items'] = []
  let whole = true
  for (const el of document.querySelectorAll<HTMLElement>('[data-gallery-src], [data-waiting]')) {
    if (el.dataset.waiting !== undefined) {
      // Files not posted yet have a group of their own, and are all here.
      if (!group && !el.closest('[data-put-away]')) whole = false
      continue
    }
    if ((el.dataset.galleryGroup ?? '') !== group || el.closest('[data-put-away]')) continue
    const src = el.dataset.gallerySrc!
    if (seen.has(src)) continue
    seen.add(src)
    items.push({
      src,
      name: el.dataset.galleryName || src,
      mime: el.dataset.galleryMime || 'image/*',
      ...(el.dataset.galleryNotes ? { notes: JSON.parse(el.dataset.galleryNotes) as string[] } : {}),
      ...sizeOf(el),
      counted: whole,
    })
  }
  return { items, whole }
}

/** How large the item's picture is: as it was given, or as the page's own copy of it shows. */
function sizeOf(el: HTMLElement) {
  const given = el.dataset.gallerySize?.split('x').map(Number)
  const [width, height] =
    given ?? (el instanceof HTMLImageElement ? [el.naturalWidth, el.naturalHeight] : [0, 0])
  return width && height ? { width, height } : {}
}

export function Gallery() {
  const { t } = useTranslation()
  const [steps, setSteps] = useState<Steps>({ items: [], whole: true })
  const { items, whole } = steps
  const [index, setIndex] = useState<number | null>(null)
  const group = useRef('')
  // The item whose file is here: the ones beside it are loaded from then on.
  const [ready, setReady] = useState<string | null>(null)
  const swipeFrom = useRef<number | null>(null)

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-gallery-src]')
      if (!el) return
      e.preventDefault()
      // The second click of two on a button that went with the first (a picture's Retry) opens nothing.
      if (e.detail > 1) return
      group.current = el.dataset.galleryGroup ?? ''
      const all = collect(group.current)
      setReady(null)
      setSteps(all)
      setIndex(
        Math.max(
          0,
          all.items.findIndex((i) => i.src === el.dataset.gallerySrc),
        ),
      )
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [])

  const open = index !== null
  useWindow(open, () => setIndex(null))
  // A picture is of the page it was opened on: it does not stay over another one.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => setIndex(null), [pathname])
  const many = items.length > 1
  // Round from one end to the other only once all are here: what follows the last one is not known before.
  const canStep = (by: number) => whole || (index !== null && items[index + by] !== undefined)
  const step = (by: number) => {
    if (canStep(by)) setIndex((i) => (i === null ? i : (i + by + items.length) % items.length))
  }

  // A long page draws its last posts a moment after its first (GrowingList): their files join the steps as
  // they come, and the one being looked at stays.
  const src = open ? items[index]?.src : undefined
  useEffect(() => {
    if (src === undefined) return
    const read = () => {
      timer = undefined
      const all = collect(group.current)
      const at = all.items.findIndex((i) => i.src === src)
      const same =
        all.whole === steps.whole &&
        all.items.length === steps.items.length &&
        all.items.every((i, n) => i.counted === steps.items[n]!.counted)
      if (at < 0 || same) return
      setSteps(all)
      setIndex(at)
    }
    // Read again after each step too: the step dropped the read that was due, and no other change may follow.
    let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(read, 200)
    const watch = new MutationObserver(() => (timer ??= setTimeout(read, 200)))
    for (const main of document.querySelectorAll('main'))
      watch.observe(main, { childList: true, subtree: true })
    return () => {
      watch.disconnect()
      clearTimeout(timer)
    }
  }, [src, steps])
  useNeighbours(items, index, src !== undefined && ready === src)
  const onReady = useCallback((of: string) => setReady(of), [])

  // Set by the image viewer while it is shown: handles the zoom keys, true when it used the key.
  const zoomKeys = useRef<ZoomKeys | null>(null)
  const popup = useRef<HTMLDivElement>(null)

  const item = open ? items[index] : undefined

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => !o && setIndex(null)}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="viewer-overlay"
          className="fixed inset-0 z-50 bg-black/90 motion-backdrop data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        />
        <DialogPrimitive.Popup
          // Keys are handled here rather than on the document: the dialog keeps focus inside, so the
          // popup always sees them first. Focusable itself, so clicking the image keeps focus inside.
          tabIndex={-1}
          // It opens with the focus on itself, not on its first button: opened from the keyboard, that
          // button's tooltip would open too, and the first Escape would close only the tooltip.
          ref={popup}
          initialFocus={popup}
          onKeyDown={(e) => {
            // The video's own seek keys win while it has focus.
            if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement).closest('video')) return
            if (e.key === 'ArrowLeft' && many) step(-1)
            else if (e.key === 'ArrowRight' && many) step(1)
            else if (
              !zoomKeys.current?.(e.key) &&
              !scrollByKey(popup.current?.querySelector<HTMLElement>('[data-viewer-text]') ?? null, e)
            )
              return
            e.preventDefault()
          }}
          className="motion-backdrop fixed inset-0 z-50 flex flex-col text-white outline-none data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        >
          {item && (
            <>
              <header className="flex items-center gap-3 px-4 py-3 text-sm">
                <DialogPrimitive.Title className="min-w-0 truncate font-medium">
                  {item.name}
                </DialogPrimitive.Title>
                {many && (
                  <span className="shrink-0 text-white/60 tabular-nums">
                    {whole ? `${index! + 1} / ${items.length}` : item.counted && `${index! + 1} / …`}
                  </span>
                )}
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {viewKind(item) === 'image' && (
                    <CopyImageButton
                      src={item.src}
                      mime={item.mime}
                      name={item.name}
                      className="sm:size-8 bg-transparent text-white/80 shadow-none hover:bg-white/10 hover:text-white"
                    />
                  )}
                  <Tip content={t('files.viewer.openInNewTab')}>
                    <a
                      href={fileUrl(item.src)}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t('files.viewer.openInNewTab')}
                      className={chrome}
                    >
                      <ExternalLinkIcon className="size-4" />
                    </a>
                  </Tip>
                  <Tip content={t('files.viewer.download')}>
                    <a
                      href={fileUrl(item.src)}
                      download={item.name}
                      aria-label={t('files.viewer.download')}
                      className={chrome}
                    >
                      <DownloadIcon className="size-4" />
                    </a>
                  </Tip>
                  <Tip content={t('files.viewer.close')} hoverOnly>
                    <DialogPrimitive.Close aria-label={t('files.viewer.close')} className={chrome}>
                      <XIcon className="size-5" />
                    </DialogPrimitive.Close>
                  </Tip>
                </div>
              </header>
              <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
                <div
                  // A size container: a picture is fitted to it before it is here (ViewerPicture).
                  // On a phone the arrows have a row of their own, under the file: beside it is no room, and over it they
                  // hid the words of a text.
                  className={cn(
                    'relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden px-4 pb-4 touch-pan-y [container-type:size] sm:px-16',
                    many && 'max-sm:pb-20',
                  )}
                  // A second click where a button just was (Retry) is not one on the ground beside the picture.
                  onClick={(e) => e.target === e.currentTarget && e.detail < 2 && setIndex(null)}
                  onPointerDown={(e) => {
                    if (e.pointerType === 'touch') swipeFrom.current = e.clientX
                  }}
                  onPointerUp={(e) => {
                    const from = swipeFrom.current
                    swipeFrom.current = null
                    if (from === null || !many) return
                    const dx = e.clientX - from
                    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1)
                  }}
                >
                  <Viewer key={item.src} item={item} zoomKeys={zoomKeys} onReady={onReady} />
                  {many && (
                    <>
                      <Tip content={t('files.viewer.previous')} hoverOnly>
                        <button
                          type="button"
                          aria-label={t('files.viewer.previous')}
                          aria-disabled={!canStep(-1)}
                          onClick={() => step(-1)}
                          className={`${arrow} left-2 sm:left-4`}
                        >
                          <ChevronLeftIcon className="size-6" />
                        </button>
                      </Tip>
                      <Tip content={t('files.viewer.next')} hoverOnly>
                        <button
                          type="button"
                          aria-label={t('files.viewer.next')}
                          aria-disabled={!canStep(1)}
                          onClick={() => step(1)}
                          className={`${arrow} right-2 sm:right-4`}
                        >
                          <ChevronRightIcon className="size-6" />
                        </button>
                      </Tip>
                    </>
                  )}
                </div>
                {/* Beside the picture, or under it where the window is narrow: over it they hid the marks they explain. */}
                {item.notes && item.notes.length > 0 && (
                  <ol
                    aria-label={t('files.viewer.notes')}
                    className="max-h-[30%] shrink-0 space-y-1.5 overflow-auto px-4 pb-4 text-sm wrap-anywhere text-white/90 sm:px-16 lg:max-h-none lg:w-64 lg:px-4"
                  >
                    {item.notes.map((note, i) => (
                      <li key={i} className="pl-4 -indent-4">
                        <span className="tabular-nums">{i + 1}.</span> {note}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

const chrome =
  'inline-flex size-8 items-center justify-center rounded-md text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/50'

const arrow =
  'absolute inline-flex size-11 items-center justify-center rounded-full bg-black/50 text-white/90 ring-1 ring-white/15 outline-none backdrop-blur hover:bg-black/70 hover:text-white focus-visible:ring-2 focus-visible:ring-white/60 aria-disabled:opacity-40 max-sm:bottom-[22px] sm:top-1/2 sm:-translate-y-1/2'

function Viewer({
  item,
  zoomKeys,
  onReady,
}: {
  item: GalleryItem
  zoomKeys: RefObject<ZoomKeys | null>
  onReady: (src: string) => void
}) {
  const kind = viewKind(item)
  const here = useCallback(() => onReady(item.src), [onReady, item.src])
  if (kind === 'image') return <ZoomableImage item={item} zoomKeys={zoomKeys} onReady={here} />
  if (kind === 'video') return <VideoViewer item={item} onReady={here} />
  if (kind === 'text') return <TextViewer item={item} onReady={here} />
  if (kind === 'pdf') return <PdfViewer item={item} onReady={here} />
  if (kind === 'audio') return <AudioViewer item={item} onReady={here} />
  return <NoPreview item={item} onReady={here} />
}

const PANEL =
  'flex max-w-full flex-col items-center gap-3 rounded-lg bg-white/5 px-10 py-8 text-center ring-1 ring-white/10'

/** A sound, played here. One the browser cannot play is offered to download. */
function AudioViewer({ item, onReady }: { item: GalleryItem; onReady: () => void }) {
  const [failed, setFailed] = useState(false)
  if (failed) return <NoPreview item={item} onReady={onReady} />
  return (
    <div className={cn(PANEL, 'px-4 sm:px-10')}>
      <AudioLines className="size-10 text-white/60" />
      <div className="font-medium wrap-anywhere">{item.name}</div>
      <audio
        src={fileUrl(item.src)}
        controls
        autoPlay
        onLoadedMetadata={onReady}
        onError={() => setFailed(true)}
        className="w-96 max-w-full"
      />
    </div>
  )
}

function NoPreview({ item, onReady }: { item: GalleryItem; onReady: () => void }) {
  const { t } = useTranslation()
  useEffect(onReady, [onReady])
  return (
    <div className={PANEL}>
      <FileIcon className="size-10 text-white/60" />
      <div className="font-medium wrap-anywhere">{item.name}</div>
      <div className="text-sm text-white/60">{t('files.viewer.noPreview')}</div>
      <a href={fileUrl(item.src)} download={item.name} className="text-sm underline underline-offset-4">
        {t('files.viewer.download')}
      </a>
    </div>
  )
}

/** Placeholders on the viewer's dark ground, whatever the page's scheme is. */
const DARK = '[&_[data-slot=skeleton]]:bg-white/10'
/** The loading bar there: the page's own colour is dark in the light scheme. */
const DARK_BAR = 'bg-white/15 [&>div]:bg-white/80'
/** A line of text over a picture that is still, or not wholly, there. */
const OVER = 'rounded-full bg-black/70 py-1 pr-1 pl-3 text-white ring-1 ring-white/15'

/** How a file the browser itself draws comes along: whether it is slow to show, or stands still. */
function useFileLoad() {
  const [state, setState] = useState<'loading' | 'here' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  return {
    attempt,
    failed: state === 'failed',
    loading: useDelayedFlag(state === 'loading'),
    slow: useDelayedFlag(state === 'loading', SLOW_LOAD_MS, attempt),
    here: () => setState('here'),
    fail: () => setState('failed'),
    retry: () => {
      setState('loading')
      setAttempt((n) => n + 1)
    },
  }
}

/** Off the page, a video still on its way goes on coming unless it is told to stop. */
const stopWhenGone = (video: HTMLVideoElement | null) =>
  video
    ? () =>
        onceGone(video, () => {
          video.removeAttribute('src')
          video.load()
        })
    : undefined

function VideoViewer({ item, onReady }: { item: GalleryItem; onReady: () => void }) {
  const { t } = useTranslation()
  const load = useFileLoad()
  if (load.failed)
    return <LoadProblem className={OVER} text={t('files.viewer.loadFailed')} onRetry={load.retry} />
  return (
    <>
      {load.loading && (
        <Loading
          label={t('loading.file')}
          className={`absolute inset-4 max-sm:bottom-20 sm:inset-x-16 ${DARK}`}
        >
          <Skeleton className="mx-auto h-full w-full max-w-5xl" />
        </Loading>
      )}
      <video
        key={load.attempt}
        ref={stopWhenGone}
        src={fileUrl(item.src)}
        controls
        autoPlay
        onLoadedData={() => {
          load.here()
          onReady()
        }}
        onError={load.fail}
        className="relative max-h-full max-w-full"
      />
      {load.slow && (
        <LoadProblem slow className={`absolute bottom-20 max-sm:bottom-24 ${OVER}`} onRetry={load.retry} />
      )}
    </>
  )
}

function PdfViewer({ item, onReady }: { item: GalleryItem; onReady: () => void }) {
  const { t } = useTranslation()
  const load = useFileLoad()
  return (
    <>
      <iframe
        key={load.attempt}
        src={fileUrl(item.src)}
        title={item.name}
        onLoad={() => {
          load.here()
          onReady()
        }}
        className="h-full w-full max-w-5xl rounded-md bg-white"
      />
      {load.loading && (
        <Loading label={t('loading.file')} className="absolute inset-x-4 top-0 sm:inset-x-16">
          <LoadingBar className={`mx-auto max-w-5xl ${DARK_BAR}`} />
        </Loading>
      )}
      {load.slow && (
        <LoadProblem slow className={`absolute bottom-8 max-sm:bottom-24 ${OVER}`} onRetry={load.retry} />
      )}
    </>
  )
}

type ZoomKeys = (key: string) => boolean

const MAX_ZOOM = 8
const STEP = 1.5

interface View {
  s: number
  x: number
  y: number
}

/**
 * An image that zooms with the wheel, a pinch, a double click, the toolbar or + - 0, toward the
 * pointer, and pans by dragging once zoomed. It never zooms out below its fitted size, and the pan
 * stops at the image's edges.
 */
function ZoomableImage({
  item,
  zoomKeys,
  onReady,
}: {
  item: GalleryItem
  zoomKeys: RefObject<ZoomKeys | null>
  onReady: () => void
}) {
  const { t } = useTranslation()
  const img = useRef<HTMLImageElement>(null)
  // Zoomed once, the file itself: what the copy for the screen leaves out shows from here on.
  const [full, setFull] = useState(false)
  const picture = useViewerPicture(item, full, onReady)
  // Taking the picture off the page does not stop its download.
  useEffect(() => {
    const el = img.current
    return () => {
      if (el) onceGone(el, () => dropDownload(el))
    }
  }, [])
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 })
  const [smooth, setSmooth] = useState(false)
  const [dragging, setDragging] = useState(false)
  const current = useRef(view)
  current.current = view
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  // Set by a pinch or a zoomed drag, so letting go does not count as a swipe to the next item.
  const gesture = useRef(false)

  function apply(next: View, animate: boolean) {
    const el = img.current
    if (!el) return
    const s = Math.min(MAX_ZOOM, Math.max(1, next.s))
    // Scaled around its centre, the image overhangs its box by (s - 1) / 2 on each side.
    const mx = ((s - 1) * el.offsetWidth) / 2
    const my = ((s - 1) * el.offsetHeight) / 2
    const v = {
      s,
      x: Math.min(mx, Math.max(-mx, next.x)),
      y: Math.min(my, Math.max(-my, next.y)),
    }
    current.current = v
    if (s > 1) setFull(true)
    setSmooth(animate)
    setView(v)
  }

  /** Zoom to `s` keeping the screen point `at` (default: the image's visible centre) in place. */
  function zoomTo(s: number, at: { x: number; y: number } | null, animate: boolean) {
    const el = img.current
    if (!el) return
    const v = current.current
    // The untransformed centre, from the layout: the rendered box is mid-animation after a smooth zoom.
    const box = (el.offsetParent ?? document.body).getBoundingClientRect()
    const cx = box.left + el.offsetLeft + el.offsetWidth / 2
    const cy = box.top + el.offsetTop + el.offsetHeight / 2
    const px = (at?.x ?? cx + v.x) - cx
    const py = (at?.y ?? cy + v.y) - cy
    const k = Math.min(MAX_ZOOM, Math.max(1, s)) / v.s
    apply({ s, x: px - k * (px - v.x), y: py - k * (py - v.y) }, animate)
  }

  // React's wheel listener is passive, so it cannot stop the page from scrolling.
  useEffect(() => {
    const el = img.current
    if (!el) return
    function onWheel(e: WheelEvent) {
      e.preventDefault()
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      zoomTo(current.current.s * Math.exp(-dy * 0.002), { x: e.clientX, y: e.clientY }, false)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  useEffect(() => {
    zoomKeys.current = (key) => {
      if (key === '+' || key === '=') zoomTo(current.current.s * STEP, null, true)
      else if (key === '-' || key === '_') zoomTo(current.current.s / STEP, null, true)
      else if (key === '0') apply({ s: 1, x: 0, y: 0 }, true)
      else return false
      return true
    }
    return () => {
      zoomKeys.current = null
    }
  })

  function onPointerDown(e: PointerEvent) {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size > 1 || current.current.s > 1) {
      gesture.current = true
      e.stopPropagation()
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(current.current.s > 1)
  }

  function onPointerMove(e: PointerEvent) {
    const last = pointers.current.get(e.pointerId)
    if (!last) return
    const others = [...pointers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const other = others[0]
    if (other) {
      // Pinch: scale by the change in finger distance around their midpoint, and follow the midpoint.
      const before = Math.hypot(last.x - other.x, last.y - other.y)
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y)
      if (before > 0) {
        zoomTo(
          current.current.s * (after / before),
          {
            x: (e.clientX + other.x) / 2,
            y: (e.clientY + other.y) / 2,
          },
          false,
        )
      }
      const v = current.current
      apply({ ...v, x: v.x + (e.clientX - last.x) / 2, y: v.y + (e.clientY - last.y) / 2 }, false)
    } else if (current.current.s > 1) {
      const v = current.current
      apply({ ...v, x: v.x + e.clientX - last.x, y: v.y + e.clientY - last.y }, false)
    }
  }

  function onPointerUp(e: PointerEvent) {
    pointers.current.delete(e.pointerId)
    if (gesture.current) e.stopPropagation()
    if (pointers.current.size === 0) {
      gesture.current = false
      setDragging(false)
    }
  }

  const zoomed = view.s > 1
  return (
    <>
      <div className="relative flex shrink-0" style={picture.fit}>
        {!picture.shown && picture.loading && (
          <Loading label={t('loading.picture')} className={`absolute inset-0 ${DARK}`}>
            <Skeleton className="size-full" />
          </Loading>
        )}
        <img
          ref={img}
          src={picture.src}
          alt={item.name}
          draggable={false}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={(e) =>
            zoomed
              ? apply({ s: 1, x: 0, y: 0 }, true)
              : zoomTo(STEP * STEP, { x: e.clientX, y: e.clientY }, true)
          }
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
          className={`relative size-full touch-none object-contain select-none ${
            smooth ? 'transition-transform duration-base ease-enter' : ''
          } ${dragging ? 'cursor-grabbing' : zoomed ? 'cursor-grab' : 'cursor-zoom-in'} ${
            picture.failed && !picture.shown ? 'invisible' : ''
          }`}
        />
        {picture.failed && !picture.shown && (
          <LoadProblem
            className={`absolute inset-0 m-auto h-fit ${OVER}`}
            text={t('loading.pictureFailed')}
            onRetry={picture.retry}
          />
        )}
      </div>
      {picture.shown && picture.loading && (
        <Loading label={t('loading.picture')} className="absolute inset-x-0 top-0">
          <LoadingBar className={DARK_BAR} />
        </Loading>
      )}
      {(picture.slow || (picture.failed && picture.shown)) && (
        <LoadProblem
          className={`absolute bottom-20 ${OVER}`}
          slow={!picture.failed}
          text={t('loading.sharperFailed')}
          onRetry={picture.retry}
        />
      )}
      <div className="absolute bottom-6 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-full bg-black/60 p-1 text-sm ring-1 ring-white/15 backdrop-blur">
        {/* Zoom out and in are on wrappers: at the end of the range they are disabled, and say so on hover. */}
        <Tip content={t('files.viewer.zoomOut')}>
          <span className="inline-flex">
            <button
              type="button"
              aria-label={t('files.viewer.zoomOut')}
              disabled={!zoomed}
              onClick={() => zoomTo(view.s / STEP, null, true)}
              className={`${chrome} rounded-full disabled:pointer-events-none disabled:opacity-40`}
            >
              <MinusIcon className="size-4" />
            </button>
          </span>
        </Tip>
        <Tip content={t('files.viewer.fit')}>
          <button
            type="button"
            onClick={() => apply({ s: 1, x: 0, y: 0 }, true)}
            className="min-w-14 rounded-full px-2 py-1 text-white/80 tabular-nums outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/50"
          >
            {Math.round(view.s * 100)}%
          </button>
        </Tip>
        <Tip content={t('files.viewer.zoomIn')}>
          <span className="inline-flex">
            <button
              type="button"
              aria-label={t('files.viewer.zoomIn')}
              disabled={view.s >= MAX_ZOOM}
              onClick={() => zoomTo(view.s * STEP, null, true)}
              className={`${chrome} rounded-full disabled:pointer-events-none disabled:opacity-40`}
            >
              <PlusIcon className="size-4" />
            </button>
          </span>
        </Tip>
      </div>
    </>
  )
}

const TEXT_LIMIT = 1_000_000 // characters; past that the panel only shows the start

function TextViewer({ item, onReady }: { item: GalleryItem; onReady: () => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const ctrl = new AbortController()
    fetch(fileUrl(item.src), { signal: ctrl.signal })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status))
        return r.arrayBuffer()
      })
      .then((loaded) => {
        setText(withoutTerminalCodes(textOf(loaded)))
        onReady()
      })
      .catch(() => !ctrl.signal.aborted && setFailed(true))
    return () => ctrl.abort()
  }, [item.src, attempt, onReady])
  const retry = () => {
    setFailed(false)
    setAttempt((n) => n + 1)
  }

  const slow = useDelayedFlag(!failed && text === null)
  const stuck = useDelayedFlag(!failed && text === null, SLOW_LOAD_MS, attempt)
  if (failed) return <LoadProblem className={OVER} text={t('files.viewer.loadFailed')} onRetry={retry} />
  if (text === null)
    return slow ? (
      <>
        <Loading
          label={t('loading.file')}
          className={`h-full w-full max-w-5xl rounded-md bg-neutral-900 p-4 ring-1 ring-white/10 ${DARK}`}
        >
          <SkeletonText lines={10} />
        </Loading>
        {stuck && (
          <LoadProblem slow className={`absolute bottom-8 max-sm:bottom-24 ${OVER}`} onRetry={retry} />
        )}
      </>
    ) : null
  const cut = text.length > TEXT_LIMIT
  const plain = (
    <pre
      data-viewer-text=""
      tabIndex={0}
      className="h-full w-full max-w-5xl overflow-auto rounded-md bg-neutral-900 p-4 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap text-neutral-100 ring-1 ring-white/10 outline-none select-text focus-visible:ring-2 focus-visible:ring-white/70"
    >
      {cut ? text.slice(0, TEXT_LIMIT) : text || t('files.viewer.empty')}
      {cut && (
        <span className="mt-4 block text-white/50">
          {t('files.viewer.cut', { limit: formatNumber(TEXT_LIMIT) })}
        </span>
      )}
    </pre>
  )
  return <TextFile name={item.name} mime={item.mime} text={text} plain={plain} />
}

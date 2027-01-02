import { PlayIcon, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { COPY_IMAGE_OVERLAY, CopyImageButton } from '#/components/CopyImage'
import { galleryItem } from '#/components/Gallery'
import { ImageWithPlaceholder, PictureRetry, usePictureState } from '#/components/ImageWithPlaceholder'
import { PdfThumb } from '#/components/PdfThumb'
import { Tip } from '#/components/ui/tooltip'
import { annotationNotes } from '#/lib/annotations'
import type { Attachment } from '#/lib/api'
import { isPicture, viewKind } from '#/lib/fileKinds'
import { fileSize } from '#/lib/format'
import { fileUrl } from '#/lib/pictures'

type Item = Attachment & { url: string; width?: number; height?: number }

/**
 * Image, video and PDF thumbnails, everything else a link; a click opens the gallery. A picture that
 * was drawn on before it was attached lists the notes that explain its marks, numbered the way the
 * picture numbers them. With `onRemove` each file has its × beside it.
 */
export function Attachments({ items, onRemove }: { items: Item[]; onRemove?: (file: Item) => void }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <div className="mt-3 flex flex-wrap items-start gap-3">
      {items.map((a) => {
        if (!onRemove) return <Tile key={a.id} a={a} />
        const label = t('ticketPage.removeNamed', { name: a.name })
        return (
          <div key={a.id} className="flex max-w-full items-start gap-0.5">
            <Tile a={a} />
            <Tip content={label}>
              <button
                type="button"
                aria-label={label}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onRemove(a)}
              >
                <X className="size-3.5" />
              </button>
            </Tip>
          </div>
        )
      })}
    </div>
  )
}

function Tile({ a }: { a: Item }) {
  if (isPicture(a)) return <PictureThumb a={a} />
  const url = fileUrl(a.url)
  const gallery = galleryItem({ src: a.url, name: a.name, mime: a.mime })
  if (viewKind(a) === 'video')
    return (
      <Tip content={a.name}>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          aria-label={a.name}
          className="group relative block min-w-0 overflow-hidden rounded-md border bg-black"
          {...gallery}
        >
          <video src={url} preload="metadata" muted className="max-h-72 max-w-xl" />
          <span className="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors group-hover:bg-black/35">
            <span className="flex size-12 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20">
              <PlayIcon className="size-5 translate-x-px fill-current" />
            </span>
          </span>
        </a>
      </Tip>
    )
  if (a.mime === 'application/pdf') return <PdfThumb url={a.url} name={a.name} size={a.size} />
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="min-w-0 text-sm wrap-anywhere underline underline-offset-4"
      {...gallery}
    >
      {a.name} <span className="whitespace-nowrap text-muted-foreground">({fileSize(a.size)})</span>
    </a>
  )
}

/** The most a thumbnail takes of the page, each way: max-w-72 and max-h-72. */
const THUMB = 288
/** Narrower than this, the copy button would cover the picture and take the press that opens it: the viewer has one. */
const ROOM_TO_COPY = 100
/** The width of an SVG that says only its shape: it has none of its own, and would be a dot. */
const SHAPE_ONLY = 192

/**
 * One picture as a thumbnail: its small copy, in a place of its own shape from the start, so what follows it
 * does not move when it arrives.
 */
function PictureThumb({ a }: { a: Item }) {
  const { t } = useTranslation()
  const picture = usePictureState(a.url)
  const notes = annotationNotes(a.annotations)
  const { width, height } = a
  const shape =
    width && height
      ? { width: Math.min(width, THUMB, (THUMB * width) / height), aspectRatio: `${width} / ${height}` }
      : undefined
  // A picture whose size the board does not know (an SVG) says it once it is there.
  const box = useRef<HTMLDivElement>(null)
  const [drawn, setDrawn] = useState<number>()
  const [shapeOnly, setShapeOnly] = useState(false)
  useLayoutEffect(() => {
    if (!picture.settled) return
    const img = box.current?.querySelector('img')
    const none = !!img && !picture.failed && img.clientWidth < 4
    setShapeOnly(none)
    setDrawn(none ? SHAPE_ONLY : img?.clientWidth)
  }, [picture.settled, picture.failed])
  const wide = shape?.width ?? drawn
  return (
    <div ref={box} className="group/thumb relative max-w-72 min-w-0">
      <Tip content={a.name}>
        <a
          href={fileUrl(a.url)}
          target="_blank"
          rel="noreferrer"
          className="relative block w-fit max-w-full overflow-hidden rounded-md"
          {...galleryItem({ src: a.url, name: a.name, mime: a.mime, notes, width, height })}
        >
          <ImageWithPlaceholder
            picture={picture}
            alt={a.name}
            style={shape ?? (shapeOnly ? { width: SHAPE_ONLY } : undefined)}
            className="block max-h-72 max-w-full cursor-zoom-in rounded-md border object-contain"
            loadingClassName={shape ? undefined : 'h-40 w-48'}
          />
        </a>
      </Tip>
      {wide !== undefined && wide >= ROOM_TO_COPY && (
        <CopyImageButton src={a.url} mime={a.mime} name={a.name} className={COPY_IMAGE_OVERLAY} />
      )}
      <PictureRetry picture={picture} />
      {notes.length > 0 && (
        <ol
          aria-label={t('files.attachments.notesOn', { name: a.name })}
          className="mt-1 space-y-0.5 text-xs text-muted-foreground"
        >
          {notes.map((note, i) => (
            <li key={i}>
              <span className="tabular-nums">{i + 1}.</span> {note}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

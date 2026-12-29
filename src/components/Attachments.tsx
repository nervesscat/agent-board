import { PlayIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { COPY_IMAGE_OVERLAY, CopyImageButton } from '#/components/CopyImage'
import { galleryItem } from '#/components/Gallery'
import { ImageWithPlaceholder, PictureRetry, usePictureState } from '#/components/ImageWithPlaceholder'
import { PdfThumb } from '#/components/PdfThumb'
import { Tip } from '#/components/ui/tooltip'
import { annotationNotes } from '#/lib/annotations'
import type { Attachment } from '#/lib/api'
import { viewKind } from '#/lib/fileKinds'
import { fileUrl } from '#/lib/pictures'

type Item = Attachment & { url: string; width?: number; height?: number }

/**
 * Image, video and PDF thumbnails, everything else a link; a click opens the gallery. A picture that
 * was drawn on before it was attached lists the notes that explain its marks, numbered the way the
 * picture numbers them.
 */
export function Attachments({ items }: { items: Item[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <div className="mt-3 flex flex-wrap items-start gap-3">
      {items.map((a) => {
        if (a.mime.startsWith('image/')) return <PictureThumb key={a.id} a={a} />
        const url = fileUrl(a.url)
        const gallery = galleryItem({ src: a.url, name: a.name, mime: a.mime })
        return viewKind(a) === 'video' ? (
          <Tip key={a.id} content={a.name}>
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              aria-label={a.name}
              className="group relative block overflow-hidden rounded-md border bg-black"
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
        ) : a.mime === 'application/pdf' ? (
          <PdfThumb key={a.id} url={a.url} name={a.name} size={a.size} />
        ) : (
          <a
            key={a.id}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="text-sm underline underline-offset-4"
            {...gallery}
          >
            {a.name}{' '}
            <span className="text-muted-foreground">
              ({t('files.attachments.sizeKb', { kb: Math.round(a.size / 1024) })})
            </span>
          </a>
        )
      })}
    </div>
  )
}

/** The most a thumbnail takes of the page, each way: max-w-72 and max-h-72. */
const THUMB = 288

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
  return (
    <div className="group/thumb relative max-w-72">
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
            style={shape}
            className="block max-h-72 max-w-full cursor-zoom-in rounded-md border object-contain"
            loadingClassName={shape ? undefined : 'h-40 w-48'}
          />
        </a>
      </Tip>
      <CopyImageButton src={a.url} mime={a.mime} name={a.name} className={COPY_IMAGE_OVERLAY} />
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

import { Link } from '@tanstack/react-router'
import { FileIcon, FileText, MessageSquare, PlayIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { COPY_IMAGE_OVERLAY, CopyImageButton } from '#/components/CopyImage'
import { galleryItem } from '#/components/Gallery'
import {
  ImageWithPlaceholder,
  type PictureState,
  PictureRetry,
  usePictureState,
} from '#/components/ImageWithPlaceholder'
import { RowProjectName } from '#/components/Scope'
import { buttonVariants } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import type { GalleryFile } from '#/lib/api'
import { annotationNotes } from '#/lib/annotations'
import { isPicture } from '#/lib/fileKinds'
import { ago, fileSize, stamp } from '#/lib/format'
import { named } from '#/lib/named'
import { fileUrl } from '#/lib/pictures'
import { useNow } from '#/lib/useNow'
import { cn } from '#/lib/utils'

/**
 * The project's files as a grid of tiles. A click on a tile opens the file in the lightbox
 * (`#/components/Gallery`), whose arrows step through the tiles loaded so far, apart from any other
 * file on the page. Thumbnails cost little: an image loads once it nears the screen, a video only its
 * first frame, and a PDF or any other file is an icon until it is opened.
 */
const GROUP = 'project-files'

export function FileGrid({
  files,
  nameOf,
}: {
  files: GalleryFile[]
  /** The project's name, where the files are of several. */
  nameOf?: (projectId: number) => string | undefined
}) {
  // "20 min ago" goes on in a page left open, with no new file too.
  useNow(60_000)
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {files.map((f) => (
        <FileTile key={f.id} file={f} project={nameOf?.(f.projectId)} />
      ))}
    </ul>
  )
}

function FileTile({ file: f, project }: { file: GalleryFile; project: string | undefined }) {
  const { t } = useTranslation()
  const ticket = { id: String(f.projectId), ticketId: String(f.ticket.id) }
  // A lane's file is under its top-level ticket, whose page also shows the lane's posts and replies.
  const name = `#${f.ticket.id} ${f.ticket.title}`
  const lane = f.lane && `#${f.lane.id} ${f.lane.title}`
  const picture = usePictureState(f.url)
  const shown = isPicture(f) || f.kind === 'video'
  return (
    <li
      className="group/thumb flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card"
      data-file={f.id}
    >
      <div className="relative">
        <a
          href={fileUrl(f.url)}
          target="_blank"
          rel="noreferrer"
          aria-label={t('files.grid.open', { name: f.name })}
          className={cn(
            'relative block aspect-[4/3] overflow-hidden bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring',
            // One under another on a phone, a file with nothing to see takes the room of its mark.
            !shown && 'max-sm:aspect-auto max-sm:h-20',
          )}
          {...galleryItem(
            {
              src: f.url,
              name: f.name,
              mime: f.mime,
              notes: annotationNotes(f.annotations),
              width: f.width,
              height: f.height,
            },
            GROUP,
          )}
        >
          <Thumb file={f} picture={picture} />
        </a>
        {isPicture(f) && (
          <>
            <CopyImageButton src={f.url} mime={f.mime} name={f.name} className={COPY_IMAGE_OVERLAY} />
            <PictureRetry picture={picture} />
          </>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1 p-2 text-xs">
        <Tip content={`${f.name} · ${fileSize(f.size)}`}>
          <div data-slot="file-name" className="truncate text-sm font-medium">
            {f.name}
          </div>
        </Tip>
        <RowProjectName name={project} />
        <Tip content={name}>
          <Link
            to="/projects/$id/features/$ticketId"
            params={ticket}
            className="truncate underline-offset-4 hover:underline"
          >
            <span className="text-muted-foreground">#{f.ticket.id}</span> {f.ticket.title}
          </Link>
        </Tip>
        {lane && (
          <Tip content={t('files.grid.inLaneTip', { lane })}>
            <div className="truncate text-muted-foreground">{t('files.grid.inLane', { lane })}</div>
          </Tip>
        )}
        <div className="mt-auto flex min-h-6 items-center justify-between gap-2 text-muted-foreground">
          <Tip content={t('ticketPage.summaryBy', { name: f.uploadedBy, when: stamp(f.createdAt) })}>
            <time dateTime={f.createdAt}>{ago(f.createdAt)}</time>
          </Tip>
          {/* The post or the reply it came with. */}
          {f.anchor && (
            <Tip content={t('files.grid.openThread')}>
              <Link
                to="/projects/$id/features/$ticketId"
                params={ticket}
                hash={f.anchor}
                aria-label={named(t('files.grid.openThread'), f.name)}
                className={buttonVariants({ variant: 'ghost', size: 'icon-xs' })}
              >
                <MessageSquare />
              </Link>
            </Tip>
          )}
        </div>
      </div>
    </li>
  )
}

/** A picture fills its tile from its top left corner: that is where a screen says what it is. */
const START = 'size-full object-cover object-left-top'

function Thumb({ file: f, picture }: { file: GalleryFile; picture: PictureState }) {
  if (isPicture(f)) return <ImageWithPlaceholder picture={picture} alt={f.name} className={START} />
  if (f.kind === 'video')
    return (
      <>
        <video src={fileUrl(f.url)} preload="metadata" muted playsInline className={START} />
        <span className="absolute inset-0 flex items-center justify-center bg-black/20">
          <span className="flex size-10 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/20">
            <PlayIcon className="size-4 translate-x-px fill-current" />
          </span>
        </span>
      </>
    )
  const Icon = f.kind === 'docs' ? FileText : FileIcon
  const extension = f.name.includes('.') ? f.name.split('.').pop()!.toUpperCase() : ''
  return (
    <span className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
      <Icon className="size-8" />
      {extension && <span className="max-w-full truncate px-2 text-xs font-medium">{extension}</span>}
    </span>
  )
}

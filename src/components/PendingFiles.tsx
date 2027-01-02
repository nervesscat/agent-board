import { FileText, Loader2, X } from 'lucide-react'
import { type ClipboardEvent, type DragEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useDiscardChanges } from '#/components/DiscardChanges'
import { galleryItem } from '#/components/Gallery'
import { Tip } from '#/components/ui/tooltip'
import { annotationsOf, keepAnnotations } from '#/lib/annotations'
import { errorMessage, upload } from '#/lib/api'
import { isPicture } from '#/lib/fileKinds'
import { fileSize } from '#/lib/format'
import { cn } from '#/lib/utils'

/**
 * Files picked for an update or comment but not posted yet: a chip each, which opens the file in
 * the gallery (stepping through this form's files only), with a way to drop it. `uploading` marks
 * the ones still on their way to the server. With `thumbnails`, images show as a picture you can
 * see rather than a chip, the way they will look once attached.
 */
export function PendingFiles({
  files,
  onChange,
  uploading,
  thumbnails = false,
}: {
  files: File[]
  onChange: (files: File[]) => void
  uploading?: (file: File) => boolean
  thumbnails?: boolean
}) {
  const { t } = useTranslation()
  // Object URLs for the thumbnails and the gallery, released when the list changes or the form goes
  // away. They are made in the same effect that releases them: React may run an effect, clean it up
  // and run it again (it does in development), and URLs made once outside it would be revoked by then.
  const [urls, setUrls] = useState<ReadonlyMap<File, string>>(new Map())
  useEffect(() => {
    const made = new Map(files.map((f) => [f, URL.createObjectURL(f)] as const))
    setUrls(made)
    return () => made.forEach((u) => URL.revokeObjectURL(u))
  }, [files])
  const group = `pending-${useId()}`

  const remove = (i: number) => onChange(files.filter((_, j) => j !== i))

  return (
    <>
      {files.map((f, i) =>
        thumbnails && isPicture({ mime: f.type }) ? (
          <Tip key={`${f.name}-${f.size}-${f.lastModified}-${i}`} content={f.name}>
            <span className="relative inline-block">
              <button
                type="button"
                className="block cursor-zoom-in"
                aria-label={t('files.pending.preview', { name: f.name })}
                {...galleryItem({ src: urls.get(f) ?? '', name: f.name, mime: f.type }, group)}
              >
                <img
                  src={urls.get(f)}
                  alt={f.name}
                  className={cn(
                    'h-28 max-w-56 rounded-md border object-cover',
                    uploading?.(f) && 'opacity-60',
                  )}
                />
              </button>
              {uploading?.(f) && (
                <Loader2
                  className="pointer-events-none absolute top-1/2 left-1/2 size-5 -translate-1/2 animate-spin text-foreground"
                  aria-label={t('files.pending.uploading')}
                />
              )}
              <Tip content={t('files.pending.remove')}>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  className="absolute -top-2 -right-2 inline-flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground hover:text-foreground"
                  aria-label={t('files.pending.removeNamed', { name: f.name })}
                >
                  <X className="size-3" />
                </button>
              </Tip>
            </span>
          </Tip>
        ) : (
          <Tip key={`${f.name}-${f.size}-${f.lastModified}-${i}`} content={f.name}>
            <span className="inline-flex max-w-56 items-center gap-1.5 rounded-md border bg-muted/60 py-0.5 pr-0.5 pl-1 text-xs">
              <button
                type="button"
                className="inline-flex min-w-0 cursor-zoom-in items-center gap-1.5 rounded-sm hover:underline"
                aria-label={t('files.pending.preview', { name: f.name })}
                {...galleryItem(
                  { src: urls.get(f) ?? '', name: f.name, mime: f.type || 'application/octet-stream' },
                  group,
                )}
              >
                {isPicture({ mime: f.type }) ? (
                  <img src={urls.get(f)} alt="" className="size-5 shrink-0 rounded-sm object-cover" />
                ) : (
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{f.name}</span>
                {uploading?.(f) ? (
                  <Loader2
                    className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                    aria-label={t('files.pending.uploading')}
                  />
                ) : (
                  <span className="shrink-0 text-muted-foreground">{fileSize(f.size)}</span>
                )}
              </button>
              <Tip content={t('files.pending.remove')}>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
                  aria-label={t('files.pending.removeNamed', { name: f.name })}
                >
                  <X className="size-3.5" />
                </button>
              </Tip>
            </span>
          </Tip>
        ),
      )}
    </>
  )
}

/**
 * Asks before the page is left with files picked and not sent (`files`; none while they are on their way): this
 * browser keeps the text of a draft (src/lib/draft.ts), never its files. `drop` lets them go.
 */
export function UnsentFiles({ files, drop }: { files: File[]; drop: () => void }) {
  const { t } = useTranslation()
  const { question } = useDiscardChanges(files.length > 0, drop, { why: t('discardChanges.files') })
  return question
}

/**
 * Paste and drag-and-drop for an attachment form: spread `props` on the form and give
 * `className` to it for the drop highlight. Pasting files (a screenshot, files copied in the
 * file manager) adds them; a paste that also carries text is left to the textarea.
 */
export function useFileDrop(add: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false)
  // dragenter/dragleave fire for every child crossed, so count them.
  const depth = useRef(0)
  const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')

  const props = {
    onPaste: (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData.files)
      if (!files.length || e.clipboardData.types.includes('text/plain')) return
      e.preventDefault()
      add(files.map(named))
    },
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      depth.current++
      setDragging(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: DragEvent) => {
      if (!hasFiles(e)) return
      if (--depth.current <= 0) {
        depth.current = 0
        setDragging(false)
      }
    },
    // Cleared on the way down: a drop the rich text editor takes for itself never bubbles back up.
    onDropCapture: () => {
      depth.current = 0
      setDragging(false)
    },
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      add(Array.from(e.dataTransfer.files))
    },
  }
  return { props, className: cn(dragging && 'ring-2 ring-primary/50 ring-offset-2 ring-offset-background') }
}

/**
 * Files uploaded as soon as they are added, for a form whose owner does not exist yet (a new
 * ticket): `ids` are the uploads to send along with it, `uploading` is true until every one has
 * arrived. A file that fails to upload is dropped with a toast. Uploads that are removed or never
 * sent stay on the server unattached. A picture the canvas flattened goes with the notes drawn on it.
 */
export function useUploads() {
  // Kept apart, so the list (and its thumbnails) changes only when files are added or removed.
  const [files, setFiles] = useState<File[]>([])
  const [ids, setIds] = useState<ReadonlyMap<File, number>>(new Map())
  // One upload after another, so the board numbers a batch's rows in the order the files were picked
  // (it lists the ticket's attachments by when they arrived).
  const sending = useRef<Promise<unknown>>(Promise.resolve())
  const add = (added: File[]) => {
    const picked = added.map(named)
    setFiles((prev) => [...prev, ...picked])
    for (const file of picked)
      sending.current = sending.current.then(() =>
        upload(file, annotationsOf(file)).then(
          (a) => setIds((prev) => new Map(prev).set(file, a.id)),
          (err) => {
            toast.error(`${file.name}: ${errorMessage(err)}`)
            setFiles((prev) => prev.filter((f) => f !== file))
          },
        ),
      )
  }
  return {
    add,
    files,
    /** For PendingFiles: the files left in the list. */
    setFiles,
    isUploading: (file: File) => !ids.has(file),
    uploading: files.some((f) => !ids.has(f)),
    ids: files.flatMap((f) => ids.get(f) ?? []),
    clear: () => {
      setFiles([])
      setIds(new Map())
    },
  }
}

/** Pasted screenshots all arrive as "image.png": give them a name that tells them apart. */
function named(f: File) {
  if (!/^image\.\w+$/.test(f.name)) return f
  const stamp = new Date().toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')
  const renamed = new File([f], `pasted-${stamp}.${f.name.split('.').pop()}`, {
    type: f.type,
    lastModified: f.lastModified,
  })
  // A renamed File is a different object: the document the canvas drew on the one it replaces goes
  // with it, since the upload looks the document up on the file it is handed.
  const doc = annotationsOf(f)
  if (doc) keepAnnotations(renamed, doc)
  return renamed
}

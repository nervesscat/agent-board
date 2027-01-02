import type { TFunction } from 'i18next'

import { shared } from '#/i18n'

/**
 * What kind of file an upload is, from its type and its name: how the lightbox shows it
 * (`viewKind`), and which of the project gallery's filters it falls under (`fileKind`). The server
 * filters the gallery with the same rules in SQL (src/server/gallery.ts), so both agree.
 */

// Text is fetched and shown in the lightbox's own panel: in an iframe, a dark-mode browser draws plain
// text light on a transparent page, which vanishes against a white frame.
export const TEXT_MIMES = [
  'text/',
  'application/json',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
]
// Browsers give some text files no type at all (.md, .log), so the name decides for those.
export const TEXT_EXTENSIONS = [
  'txt',
  'md',
  'markdown',
  'log',
  'json',
  'jsonl',
  'csv',
  'tsv',
  'yml',
  'yaml',
  'xml',
  'toml',
  'ini',
  'env',
  'diff',
  'patch',
  'sh',
  'sql',
  ...['', 'c', 'm'].flatMap((p) => ['js', 'jsx', 'ts', 'tsx'].map((e) => `${p}${e}`)),
  'py',
  'go',
  'rs',
  'java',
  'css',
  'htm',
  'html',
  'out',
  'err',
  'conf',
  'cfg',
  'ps1',
  'bat',
  'rb',
  'php',
  'c',
  'h',
  'cpp',
  'cs',
  'kt',
  'swift',
  'vue',
  'scss',
  'srt',
  'vtt',
]
// Office and other documents: no preview in the lightbox, but filed with the text in the gallery.
export const DOCUMENT_MIMES = [
  'application/msword',
  'application/rtf',
  'application/vnd.ms-',
  'application/vnd.openxmlformats-officedocument.',
  'application/vnd.oasis.opendocument.',
]
export const DOCUMENT_EXTENSIONS = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf']

/** The gallery's filters, in the order they are offered. */
export const FILE_KINDS = ['image', 'video', 'pdf', 'docs', 'other'] as const
export type FileKind = (typeof FILE_KINDS)[number]

/** A filter's name in the language shown (pass the `t` of `useTranslation()` when drawing it in a component). */
export const fileKindLabel = (kind: FileKind, t: TFunction = shared.t): string => t(`gallery.kind.${kind}`)

/**
 * The gallery's orders, in the order they are offered; newest first by default. Name orders ignore
 * case; by type is by kind (in FILE_KINDS' order), then name. Ties go by id.
 */
export const GALLERY_SORTS = ['newest', 'oldest', 'name', 'name-desc', 'largest', 'smallest', 'type'] as const
export type GallerySort = (typeof GALLERY_SORTS)[number]

/** An order's name in the language shown. */
export const gallerySortLabel = (sort: GallerySort, t: TFunction = shared.t): string =>
  t(`gallery.sort.${sort}`)

export interface FileLike {
  mime: string
  name: string
}

const extension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

const isText = ({ mime, name }: FileLike) =>
  TEXT_MIMES.some((p) => mime.startsWith(p)) || TEXT_EXTENSIONS.includes(extension(name))

/**
 * A TypeScript source (.ts, .mts) is typed video/mp2t by the browser, as an MPEG transport stream is: for that
 * type the name decides, so the source reads as text. Any other video type is a video.
 */
export const isVideo = (f: FileLike) =>
  f.mime.startsWith('video/') && !(f.mime === 'video/mp2t' && TEXT_EXTENSIONS.includes(extension(f.name)))

/** The picture types no browser but Safari draws: a phone's HEIC, a scanner's TIFF, a camera's or a design program's own. */
const UNDRAWN = /^image\/(hei[cf]|tiff|vnd\.(?!microsoft\.icon)|x-(adobe|canon|nikon|sony|photoshop))/

/** A picture the page can show; any other is a file with its name, to open elsewhere. */
export const isPicture = ({ mime }: Pick<FileLike, 'mime'>) =>
  mime.startsWith('image/') && !UNDRAWN.test(mime)

/** How the lightbox shows a file: `file` is a Download panel. */
export function viewKind(f: FileLike): 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'file' {
  if (isPicture(f)) return 'image'
  if (isVideo(f)) return 'video'
  if (f.mime.startsWith('audio/')) return 'audio'
  if (f.mime === 'application/pdf') return 'pdf'
  if (isText(f)) return 'text'
  return 'file'
}

/** How a text file is drawn: as the text or the table its source stands for, or plain, as it is. */
export function textKind({ mime, name }: FileLike): 'markdown' | 'csv' | 'tsv' | 'plain' {
  const ends = extension(name)
  if (ends === 'md' || ends === 'markdown' || mime.startsWith('text/markdown')) return 'markdown'
  if (ends === 'tsv' || mime.startsWith('text/tab-separated-values')) return 'tsv'
  if (ends === 'csv' || mime.startsWith('text/csv')) return 'csv'
  return 'plain'
}

/** Which of the gallery's filters a file falls under. */
export function fileKind(f: FileLike): FileKind {
  if (f.mime.startsWith('image/')) return 'image'
  const view = viewKind(f)
  if (view === 'text') return 'docs'
  if (view !== 'file' && view !== 'audio') return view
  if (DOCUMENT_MIMES.some((p) => f.mime.startsWith(p)) || DOCUMENT_EXTENSIONS.includes(extension(f.name)))
    return 'docs'
  return 'other'
}

/** The kinds named in a comma-separated list (`image,pdf`), unknown names left out. */
export function parseKinds(value: unknown): FileKind[] {
  if (typeof value !== 'string') return []
  const named = new Set(value.split(','))
  return FILE_KINDS.filter((k) => named.has(k))
}

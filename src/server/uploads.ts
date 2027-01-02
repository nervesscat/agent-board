import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { eq, sql } from 'drizzle-orm'

import { db, schema } from '#/db'
import { annotationDocSchema, type AnnotationDoc } from '#/lib/annotations'
import { HttpError, notFound } from './http'
import { dimensionsOf, makeCopies } from './pictures'
import { fileStore } from './storage'

const MAX_BYTES = 200 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.log': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.m4v': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
}
/** No type: what a command line sends with a file, and what the board stored for a name it did not know. */
const UNTYPED = 'application/octet-stream'

export function mimeFor(name: string, fallback = UNTYPED) {
  return MIME_BY_EXT[path.extname(name).toLowerCase()] ?? fallback
}

/** A file's type: what came with it, or what its name says when that is none. */
const typeOf = (given: string | undefined, name: string, fallback?: string) =>
  given && given !== UNTYPED ? given : mimeFor(name, fallback)

/**
 * Gives the files stored without a type the one their name says, once as the server starts: a sound an agent
 * attached was a file without a preview, and a picture sent from a command line a link.
 */
export function typeUntypedFiles() {
  const { attachments } = schema
  const untyped = db
    .select({ id: attachments.id, name: attachments.name })
    .from(attachments)
    .where(sql`${attachments.mime} IN (${UNTYPED}, '')`)
    .all()
  let typed = 0
  for (const { id, name } of untyped) {
    const mime = mimeFor(name)
    if (mime === UNTYPED) continue
    db.update(attachments).set({ mime }).where(eq(attachments.id, id)).run()
    typed++
  }
  return typed
}

/** The types a browser shows inline on the board's origin without running them. Anything else is a download. */
const INLINE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'application/pdf',
  'text/plain',
  'text/markdown',
  'application/json',
])
const PLAIN_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

/** The inline types that are text: a browser without their charset reads them as windows-1252. */
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'application/json'])
const PLAIN_PARAM = /^([a-z0-9!#$&^_.+-]+)=(?:([a-z0-9!#$&^_.:+-]+)|"([a-z0-9!#$&^_.:+-]*)")$/

/** The charset a mime names, or null when it names none or anything after its type is not a plain `name=value`. */
function charsetIn(params: string[]): string | null {
  let charset: string | null = null
  for (const param of params.map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    const m = PLAIN_PARAM.exec(param)
    if (!m) return null
    if (m[1] === 'charset') charset ??= m[2] ?? m[3] ?? null
  }
  return charset || null
}

/**
 * How an upload is served: the one type its stored mime names (what follows a `;` is left out, but for the
 * charset of a text type, and a value naming more than one type is not a type, so it is served as
 * octet-stream), and whether it may be shown inline. Markup (HTML, SVG, XML) and any type not in the list is
 * a download.
 */
export function serveAs(mime: string): { type: string; inline: boolean } {
  const [first, ...params] = mime.split(';')
  const type = first!.trim().toLowerCase()
  if (!PLAIN_TYPE.test(type)) return { type: 'application/octet-stream', inline: false }
  const charset = TEXT_TYPES.has(type) ? charsetIn(params) : null
  return { type: charset ? `${type}; charset=${charset}` : type, inline: INLINE_TYPES.has(type) }
}

/**
 * The extension a stored file keeps. Only a short plain one: what follows the last dot of a long name
 * can be most of the name, and the stored name (an id and that part) must fit a file name.
 */
const storedExtension = (name: string) => {
  const ext = path.extname(name).toLowerCase()
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ''
}

/** The bytes go to the file store first: if it cannot take them, no attachment row is left behind. */
async function store(
  name: string,
  mime: string,
  bytes: Buffer,
  actor: string,
  annotations: AnnotationDoc | null = null,
) {
  if (bytes.length > MAX_BYTES) throw new HttpError(413, `file exceeds ${MAX_BYTES / 1024 / 1024} MB`)
  const storedAs = `${crypto.randomUUID()}${storedExtension(name)}`
  await fileStore.put(storedAs, bytes, mime)
  const row = db
    .insert(schema.attachments)
    .values({ name: path.basename(name), mime, size: bytes.length, storedAs, uploadedBy: actor, annotations })
    .returning()
    .get()
  makeCopies(row)
  return row
}

/**
 * The annotation document a browser sent with a picture it drew on: the shapes and their notes, the
 * file itself being the flattened picture. A 400 naming the field when it is not one.
 */
export function parseAnnotations(value: unknown): AnnotationDoc {
  const parsed = annotationDocSchema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const where = issue?.path.length ? `annotations.${issue.path.join('.')}` : 'annotations'
    throw new HttpError(400, `${where} is not an annotation document: ${issue?.message ?? 'invalid'}`)
  }
  return parsed.data
}

/** A picked file, with the annotations drawn on it when it came from the canvas (null otherwise). */
export async function saveUpload(file: File, actor: string, annotations?: unknown) {
  return store(
    file.name,
    typeOf(file.type, file.name),
    Buffer.from(await file.arrayBuffer()),
    actor,
    annotations === undefined || annotations === null ? null : parseAnnotations(annotations),
  )
}

/**
 * An agent on Windows hands over `C:\…` paths; a board running inside WSL reads that file at
 * `/mnt/c/…`. Other paths pass through unchanged.
 */
export function localPath(p: string, platform: NodeJS.Platform = process.platform): string {
  const m = /^([a-zA-Z]):[\\/](.*)$/.exec(p)
  if (platform === 'win32' || !m) return p
  return `/mnt/${m[1]!.toLowerCase()}/${m[2]!.replace(/\\/g, '/')}`
}

/** Agents run on this machine, so they can hand over a path instead of streaming the bytes. */
export async function saveFromPath(given: string, actor: string) {
  const filePath = localPath(given)
  if (!path.isAbsolute(filePath)) throw new HttpError(400, 'path must be absolute')
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile())
    throw new HttpError(400, `${filePath} is not a file`)
  // Too big is refused before the file is read: a buffer cannot hold more than 2 GiB.
  if (fs.statSync(filePath).size > MAX_BYTES)
    throw new HttpError(413, `file exceeds ${MAX_BYTES / 1024 / 1024} MB`)
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(filePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') throw new HttpError(403, `the board cannot read ${filePath}`)
    throw err
  }
  return store(filePath, mimeFor(filePath), bytes, actor)
}

/**
 * Saves files one after another: attachments are listed by when they arrived, and a bigger file would
 * otherwise arrive after a smaller one given later (a before and after picture swapped).
 */
export async function saveFromPaths(given: string[], actor: string) {
  const saved: Awaited<ReturnType<typeof saveFromPath>>[] = []
  for (const file of given) saved.push(await saveFromPath(file, actor))
  return saved
}

/**
 * A file sent as base64 text. A data URL (`data:image/png;base64,…`, what a browser or canvas gives) has its
 * prefix taken off, and its type is kept when the name says none. Text that is not base64, or has nothing to
 * decode, is refused with a 400: Buffer.from would skip the characters it does not know and store the rest.
 */
export async function saveBase64(name: string, data: string, actor: string, mime?: string) {
  const prefix = /^data:([^;,]*)(?:;[^,]*)?;base64,/i.exec(data)
  const text = (prefix ? data.slice(prefix[0].length) : data).replace(/\s+/g, '')
  // The padding counts toward the length, not the data: 4n+1 data characters can never be base64, and padding
  // is there only to make the length a multiple of 4. One anchored match reads both, so the time stays in
  // proportion to the length: taking the padding off with /=+$/ took the square of it on a long run of '='.
  const padding = /^[A-Za-z0-9+/_-]*(={0,2})$/.exec(text)?.[1]
  if (
    padding === undefined ||
    (text.length - padding.length) % 4 === 1 ||
    (padding !== '' && text.length % 4 !== 0)
  )
    throw new HttpError(400, 'base64 is not base64 text: send the file as base64, or as a data URL')
  const bytes = Buffer.from(text, 'base64')
  if (!bytes.length) throw new HttpError(400, 'base64 has no bytes to store')
  return store(name, typeOf(mime, name, prefix?.[1] || undefined), bytes, actor)
}

export function getAttachment(id: number) {
  const a = db.select().from(schema.attachments).where(eq(schema.attachments.id, id)).get()
  if (!a) throw notFound('attachment')
  return a
}

/** Where the file is on this machine (with STORAGE=s3, its cached copy: see ensureLocalFiles). */
export function attachmentPath(a: schema.Attachment) {
  return fileStore.localPath(a.storedAs)
}

export const attachmentUrl = (a: Pick<schema.Attachment, 'id'>) => `/api/uploads/${a.id}`

/**
 * An attachment as the board hands it out: the URL for the browser and the file on this machine for
 * agents, which cannot fetch the URL without signing in. A board inside WSL also gives the path a
 * Windows agent can open. `annotations` comes with it: the shapes drawn on the picture and their
 * numbered notes, the same document the upload carried (null for a file with none). A picture has its
 * `width` and `height`, so a page keeps its place while it loads.
 */
export function attachmentView(a: schema.Attachment, distro = process.env.WSL_DISTRO_NAME) {
  const file = attachmentPath(a)
  return {
    ...a,
    url: attachmentUrl(a),
    path: file,
    ...dimensionsOf(a),
    ...(distro ? { windowsPath: `\\\\wsl.localhost\\${distro}${file.replace(/\//g, '\\')}` } : {}),
  }
}

/**
 * Make sure every attachment found in `value` (anything with `storedAs` and `path`, at any depth) is a
 * file on this machine before an agent is handed its path. A no-op for local storage; with s3 it
 * fetches the copies the cache no longer has.
 */
export async function ensureLocalFiles<T>(value: T): Promise<T> {
  if (fileStore.kind === 'local') return value
  const keys = new Set<string>()
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (typeof o.storedAs === 'string' && typeof o.path === 'string') keys.add(o.storedAs)
    Object.values(o).forEach(walk)
  }
  walk(value)
  // One file gone from the store does not stop the answer: that file is marked missing and its path
  // left out, as with local storage (where only opening the file answers 404). Other failures (the store
  // unreachable) still fail the call.
  const gone = new Set<string>()
  await Promise.all(
    [...keys].map((k) =>
      fileStore.ensureLocal(k).catch((err) => {
        if (err instanceof HttpError && err.status === 404) gone.add(k)
        else throw err
      }),
    ),
  )
  if (gone.size) markMissing(value, gone)
  return value
}

/** Drops the path of each attachment in `gone` and marks it missing, at any depth of `value`. */
function markMissing(value: unknown, gone: Set<string>) {
  if (Array.isArray(value)) return value.forEach((v) => markMissing(v, gone))
  if (!value || typeof value !== 'object') return
  const o = value as Record<string, unknown>
  if (typeof o.storedAs === 'string' && gone.has(o.storedAs)) {
    delete o.path
    delete o.windowsPath
    o.missing = true
  }
  Object.values(o).forEach((v) => markMissing(v, gone))
}

/** Throws unless every one of `ids` is an upload not yet bound to anything. */
export function assertUnattached(ids: number[]) {
  for (const id of ids) {
    const a = getAttachment(id)
    if (a.updateId || a.commentId || a.ticketId || a.reportId)
      throw new HttpError(409, `attachment ${id} is already attached`)
  }
}

/** Bind previously uploaded files to the update, comment, ticket or report that references them. */
export function attachTo(
  ids: number[],
  owner: { updateId?: number; commentId?: number; ticketId?: number; reportId?: number },
) {
  assertUnattached(ids)
  for (const id of ids) db.update(schema.attachments).set(owner).where(eq(schema.attachments.id, id)).run()
}

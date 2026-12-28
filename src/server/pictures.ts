import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import { desc, inArray } from 'drizzle-orm'

import { db, schema } from '#/db'
import { PICTURE_SIDES, type PictureSize } from '#/lib/pictureSizes'
import { authMode, config } from './config'
import { CODECS } from './pictureCodecs'
import { type PictureInfo, pictureInfoOf } from './pictureSize'
import workerSource from './pictureWorker.mjs?raw'
import { fileStore } from './storage'

/**
 * Smaller copies of uploaded pictures (WebP), so a thumbnail does not download the whole file. They are made
 * once and kept in data/pictures beside the uploads: after an upload, when one is first asked for, and in the
 * background for the pictures that were there before. They can be deleted at any time; they are made again.
 */
const dir = path.join(config.dataDir, 'pictures')
const SIZES = Object.keys(PICTURE_SIDES) as PictureSize[]
/** Decoded, a picture takes four bytes a pixel: a larger one is sent as it is. */
const MAX_PIXELS = 40_000_000
/** A file this small is quicker to send than to make smaller. */
const MIN_BYTES = 20_000
const QUALITY = 80
/** How long a request waits for its copy before it gets the original instead. */
const WAIT_MS = 3_000
/** A worker with nothing to do ends after this, and its memory with it. */
const IDLE_MS = 20_000
const WORKERS = Math.max(1, Math.min(2, os.availableParallelism() - 1))

const MAKEABLE = ['image/png', 'image/jpeg', 'image/webp']
type Picture = Pick<schema.Attachment, 'storedAs' | 'mime'>

const copyOf = (key: string, size: PictureSize) => path.join(dir, `${key}.${size}.webp`)

// --- how large a picture is ---

const known = new Map<string, PictureInfo | null>()

/** What the file's header says, read once; null for a file that is no picture or is not on this machine now. */
function infoOf(a: Picture): PictureInfo | null {
  if (!a.mime.startsWith('image/')) return null
  const hit = known.get(a.storedAs)
  if (hit !== undefined) return hit
  const file = fileStore.localPath(a.storedAs)
  if (!fs.existsSync(file)) return null
  const info = pictureInfoOf(file)
  known.set(a.storedAs, info)
  return info
}

/** The picture's width and height as it is shown, for a page to keep its place; nothing when not known. */
export function dimensionsOf(a: Picture): { width?: number; height?: number } {
  const info = infoOf(a)
  return info ? { width: info.width, height: info.height } : {}
}

const makeable = (a: Picture) => {
  if (!MAKEABLE.includes(a.mime.split(';')[0]!.trim().toLowerCase())) return null
  const info = infoOf(a)
  return info && info.type !== 'gif' && !info.animated && info.width * info.height <= MAX_PIXELS ? info : null
}

// --- the workers ---

interface Job {
  id: number
  key: string
  file: string
  type: PictureInfo['type']
  made: Set<PictureSize>
  waiting: Map<PictureSize, ((made: boolean) => void)[]>
}

const jobs = new Map<string, Job>()
/** Asked for by a page, the last one first (it is what is on screen now); then the ones made ahead of time. */
const wanted: Job[] = []
const later: Job[] = []
/** The pictures a worker ended on: not tried again until the next start. */
const failed = new Set<string>()
interface PictureWorker {
  thread: Worker
  job: Job | null
  idle?: NodeJS.Timeout
}
const workers = new Set<PictureWorker>()
let ids = 0

/** The codecs with the addresses the worker imports them from: a worker made of text has no place to look from. */
function codecs() {
  const { resolve } = createRequire(import.meta.url)
  const at = (name: string) => pathToFileURL(resolve(name)).href
  return Object.fromEntries(
    Object.entries(CODECS).map(([name, c]) => [name, { ...c, module: at(c.module), wasm: at(c.wasm) }]),
  )
}

function settle(job: Job, size: PictureSize, made: boolean) {
  if (made) job.made.add(size)
  for (const tell of job.waiting.get(size) ?? []) tell(made)
  job.waiting.delete(size)
}

function finish(job: Job) {
  jobs.delete(job.key)
  if (job.made.size < SIZES.length) failed.add(job.key)
  for (const size of SIZES) settle(job, size, job.made.has(size))
}

/** Ends a worker. It takes a moment to go: out of `workers` first, it is given no picture meanwhile. */
function end(worker: PictureWorker) {
  workers.delete(worker)
  clearTimeout(worker.idle)
  void worker.thread.terminate()
}

function start() {
  const thread = new Worker(new URL(`data:text/javascript,${encodeURIComponent(workerSource)}`), {
    workerData: { codecs: codecs() },
    // None of the flags the board was started with: a preload for the server is not for a codec.
    execArgv: [],
  })
  thread.unref()
  const worker: PictureWorker = { thread, job: null }
  workers.add(worker)
  const done = () => {
    const job = worker.job
    worker.job = null
    if (job) finish(job)
  }
  thread.on(
    'message',
    (m: { id: number; size?: PictureSize; done?: true; error?: string; step?: string }) => {
      const job = worker.job
      if (!job || job.id !== m.id) return
      if (m.size) return settle(job, m.size, true)
      if (m.error) {
        console.error(`no smaller copy of picture ${job.key}, it is sent as it is: ${m.step}: ${m.error}`)
        try {
          // Its bytes do not decode, now or later: the original is what every size gets. Any other step (a disk
          // that is full) may work after the next start.
          if (m.step === 'decode') {
            fs.mkdirSync(dir, { recursive: true })
            for (const size of SIZES)
              if (!job.made.has(size)) {
                fs.writeFileSync(copyOf(job.key, size), '')
                settle(job, size, true)
              }
          }
        } catch (err) {
          console.error(`could not note that picture ${job.key} has no smaller copy:`, err)
        }
      }
      done()
      // A codec that stopped half way is not trusted with the next picture: that one gets a new worker.
      if (m.error) end(worker)
      next()
    },
  )
  const gone = (err?: unknown) => {
    if (!workers.delete(worker)) return
    clearTimeout(worker.idle)
    if (err) console.error('the picture worker ended:', err instanceof Error ? err.message : err)
    done()
    if (wanted.length || later.length) next()
  }
  thread.on('error', gone)
  thread.on('exit', () => gone())
  return worker
}

/** Gives the next picture to a worker, starting one when all are busy and there may be more. */
function next() {
  for (;;) {
    if (!wanted.length && !later.length) break
    let free = [...workers].find((w) => !w.job)
    // What is made ahead of time takes one worker: the others stay free for what a page asks for.
    if (!wanted.length && [...workers].some((w) => w.job)) break
    if (!free) {
      if (workers.size >= WORKERS) break
      free = start()
    }
    const job = wanted.pop() ?? later.shift()!
    clearTimeout(free.idle)
    free.job = job
    free.thread.postMessage({
      id: job.id,
      file: job.file,
      type: job.type,
      quality: QUALITY,
      copies: SIZES.map((size) => ({ size, side: PICTURE_SIDES[size], out: copyOf(job.key, size) })),
    })
  }
  for (const w of workers)
    if (!w.job) {
      clearTimeout(w.idle)
      w.idle = setTimeout(() => end(w), IDLE_MS)
      w.idle.unref()
    }
}

/** The picture's job, queued when there is none; null when its copies cannot be made. */
async function queue(a: Picture, now: boolean): Promise<Job | null> {
  if (failed.has(a.storedAs)) return null
  let job = jobs.get(a.storedAs)
  if (!job) {
    const file = await fileStore.ensureLocal(a.storedAs)
    const info = makeable(a)
    if (!info || fs.statSync(file).size < MIN_BYTES) return null
    fs.mkdirSync(dir, { recursive: true })
    // Another request may have queued it while the file was fetched.
    job = jobs.get(a.storedAs)
    if (!job) {
      job = { id: ++ids, key: a.storedAs, file, type: info.type, made: new Set(), waiting: new Map() }
      jobs.set(a.storedAs, job)
      ;(now ? wanted : later).push(job)
    }
  }
  const at = now ? later.indexOf(job) : -1
  if (at >= 0) wanted.push(...later.splice(at, 1))
  try {
    next()
  } catch (err) {
    // No worker, no copies: every picture goes on being sent as it is.
    console.error('pictures are sent as they are, no worker to make smaller copies:', err)
    for (const waiting of [...wanted.splice(0), ...later.splice(0)]) finish(waiting)
    return null
  }
  return job
}

export type Copy =
  /** The smaller copy. */
  | { kind: 'copy'; file: string; bytes: number }
  /** The original is what this size gets, now and later. */
  | { kind: 'original' }
  /** The original this time: the copy is not ready, or could not be made. */
  | { kind: 'not-ready' }

const made = (a: Picture, size: PictureSize): Copy | null => {
  const file = copyOf(a.storedAs, size)
  const bytes = fs.statSync(file, { throwIfNoEntry: false })?.size
  return bytes === undefined ? null : bytes ? { kind: 'copy', file, bytes } : { kind: 'original' }
}

/** The copy of a picture in a size, made now when there is none; the original when that takes too long. */
export async function pictureCopy(a: Picture, size: PictureSize, waitMs = WAIT_MS): Promise<Copy> {
  const ready = made(a, size)
  if (ready) return ready
  if (failed.has(a.storedAs)) return { kind: 'not-ready' }
  const job = await queue(a, true)
  if (!job) return { kind: failed.has(a.storedAs) ? 'not-ready' : 'original' }
  if (!job.made.has(size))
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs)
      const tell = () => {
        clearTimeout(timer)
        resolve()
      }
      job.waiting.set(size, [...(job.waiting.get(size) ?? []), tell])
    })
  return made(a, size) ?? { kind: 'not-ready' }
}

/** Makes the copies of a picture just uploaded, in the background. */
export function makeCopies(a: Picture) {
  if (!makeable(a)) return
  queue(a, false).catch((err) =>
    console.error(`no smaller copy of picture ${a.storedAs}:`, err instanceof Error ? err.message : err),
  )
}

/** Removes what was made from an upload, with the upload. */
export function removeCopies(key: string) {
  known.delete(key)
  failed.delete(key)
  for (const size of SIZES) fs.rmSync(copyOf(key, size), { force: true })
}

/**
 * Makes the copies of the pictures that have none, newest first and one at a time: the board had them before
 * it made copies. Only on the board itself, on its own disk: a preview runs on a copy of the data and would do
 * it all again, and a bucket's files would all be downloaded. Those make each when it is asked for.
 */
export function startMakingCopies(delayMs = 60_000) {
  let stopped = false
  const run = async () => {
    if (authMode().boardEnv !== 'production' || fileStore.kind !== 'local') return
    const rows = db
      .select({ storedAs: schema.attachments.storedAs, mime: schema.attachments.mime })
      .from(schema.attachments)
      .where(inArray(schema.attachments.mime, MAKEABLE))
      .orderBy(desc(schema.attachments.id))
      .all()
    for (const row of rows) {
      if (stopped) return
      if (made(row, 'small') && made(row, 'screen')) continue
      const job = await queue(row, false).catch(() => null)
      if (job && !job.made.has('screen'))
        await new Promise<void>((resolve) =>
          job.waiting.set('screen', [...(job.waiting.get('screen') ?? []), () => resolve()]),
        )
      // A breath between two: what a person does on the machine comes first.
      await new Promise((resolve) => setTimeout(resolve, 250).unref())
    }
  }
  const timer = setTimeout(
    () => void run().catch((err) => console.error('making picture copies:', err)),
    delayMs,
  )
  timer.unref()
  return () => {
    stopped = true
    clearTimeout(timer)
    for (const w of workers) end(w)
  }
}

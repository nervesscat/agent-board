import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'

import { db, schema } from '#/db'
import { HttpError } from './http'
import { removeCopies } from './pictures'
import { fileStore, type FileStore } from './storage'
import { slices } from './turns'

/**
 * Uploads nothing points at: no post, reply or ticket holds them, no agent has them as its picture
 * and no text links to them (`/api/uploads/<id>`). They come from a New ticket window closed without
 * creating, a file taken off a post before sending, an upload an agent never used. Once a day old
 * (younger ones may be an upload about to be attached) they are deleted: the file first, then the row.
 */

/** How long an unattached upload is left alone. */
export const KEEP_MS = 24 * 60 * 60 * 1000
const HOUR = 60 * 60 * 1000

const a = schema.attachments

/*
 * What can hold an upload is read from the database itself rather than listed here, so a table or
 * column added later (a report's files, say) can never leave its files looking unattached:
 * - an owner column on the upload's own row: every `*_id` column of attachments (post, reply,
 *   ticket, …);
 * - a foreign key from another table to attachments (an agent's picture, …);
 * - a link in any text column of any table (`/api/uploads/12`: markdown that links a file by URL).
 */
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

function tables(): string[] {
  return db
    .all<{
      name: string
    }>(
      sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '__drizzle%'`,
    )
    .map((r) => r.name)
}

/** Held by nothing: no owner column set on its row, and no row elsewhere pointing at it. */
const loose = () => {
  const owners = db
    .all<{ name: string }>(sql`select name from pragma_table_info('attachments')`)
    .map((c) => c.name)
    .filter((c) => c.endsWith('_id'))
  const refs = tables().flatMap((t) =>
    db
      .all<{ table: string; from: string }>(sql`select "table", "from" from pragma_foreign_key_list(${t})`)
      .filter((k) => k.table === 'attachments')
      .map((k) => [t, k.from] as const),
  )
  const held = [
    ...owners.map((c) => `"attachments".${quote(c)} is null`),
    ...refs.map(
      ([t, c]) => `not exists (select 1 from ${quote(t)} where ${quote(t)}.${quote(c)} = "attachments"."id")`,
    ),
  ]
  return sql.raw(held.join(' and ') || '1')
}

/** The text columns of each table, with whether its rows have a rowid to read them by. */
function textColumns() {
  const rowless = new Set(
    db.all<{ name: string }>(sql`select name from pragma_table_list where wr = 1`).map((t) => t.name),
  )
  return tables().flatMap((table) => {
    const columns = db
      .all<{ name: string; type: string }>(sql`select name, type from pragma_table_info(${table})`)
      .filter((c) => /text|char|clob/i.test(c.type))
      .map((c) => c.name)
    return columns.length ? [{ table, columns, byRowid: !rowless.has(table) }] : []
  })
}

/** The uploads the texts of a table link to (`/api/uploads/12`, relative or with the board's address), of the rows `where` leaves. */
function linksIn({ table, columns }: { table: string; columns: string[] }, where = '1'): number[] {
  // One pass over the table for all of its columns.
  const linked = columns.map((c) => `instr(${quote(c)}, '/api/uploads/')`).join(' or ')
  return db
    .all<Record<string, unknown>>(
      sql.raw(`select ${columns.map(quote).join(', ')} from ${quote(table)} where ${where} and (${linked})`),
    )
    .flatMap((row) => Object.values(row))
    .flatMap((text) => [...String(text).matchAll(/\/api\/uploads\/(\d+)/g)].map((m) => Number(m[1])))
}

/** Every upload some text links to, all read in one go: what a deletion is decided by. */
const linkedFromText = () => new Set(textColumns().flatMap((t) => linksIn(t)))

/** How many rows of a table a slice of the scan reads. */
const ROWS = 500

/**
 * The same, a slice of rows at a time with the event loop's turn in between: the scan reads the whole
 * database and would hold the server for as long as that takes. A link written meanwhile to rows already
 * read is missed, so this counts and never decides a deletion.
 */
async function linkedFromTextInSlices(): Promise<Set<number>> {
  const ids = new Set<number>()
  const pause = slices()
  for (const t of textColumns()) {
    const { from, to } = t.byRowid
      ? db.get<{ from: number | null; to: number | null }>(
          sql.raw(`select min(rowid) as "from", max(rowid) as "to" from ${quote(t.table)}`),
        )
      : { from: null, to: null }
    if (!t.byRowid) for (const id of linksIn(t)) ids.add(id)
    if (from === null || to === null) continue
    for (let at = from; at <= to; at += ROWS) {
      for (const id of linksIn(t, `rowid >= ${at} and rowid < ${at + ROWS}`)) ids.add(id)
      await pause()
    }
  }
  return ids
}

const unattached = (linked: Set<number>) =>
  db
    .select()
    .from(a)
    .where(loose())
    .all()
    .filter((r) => !linked.has(r.id))

const cutoff = (now: number) => new Date(now - KEEP_MS).toISOString()

export interface UnattachedUploads {
  /** Older than a day: what the next run deletes. */
  count: number
  bytes: number
  /** Younger than a day, left alone for now. */
  recent: number
}

export async function unattachedUploads(now = Date.now()): Promise<UnattachedUploads> {
  const rows = unattached(await linkedFromTextInSlices())
  const old = rows.filter((r) => r.createdAt < cutoff(now))
  return { count: old.length, bytes: old.reduce((n, r) => n + r.size, 0), recent: rows.length - old.length }
}

/**
 * `pnpm dev` runs on a copy of the database; with STORAGE=s3 it shares the bucket with the live board,
 * where a file its copy thinks unattached may have been attached since. A copy never deletes there.
 */
const sharedBucket = (store: FileStore) => store.kind === 's3' && !!process.env.BOARD_DATA_COPY

export interface SweepResult {
  deleted: number
  bytes: number
  /** Files the store could not delete; their rows stay for the next run. */
  failed: number
}

async function sweep(store: FileStore, now: number): Promise<SweepResult> {
  if (sharedBucket(store))
    throw new HttpError(
      409,
      'this board runs on a copy of the data and shares its bucket: it deletes nothing',
    )
  const result: SweepResult = { deleted: 0, bytes: 0, failed: 0 }
  const old = (linked: Set<number>) => unattached(linked).filter((r) => r.createdAt < cutoff(now))
  // Usually there is nothing to delete, and finding that out holds nothing up. Anything found is asked
  // about again in one go: what goes is only ever what no text links at this moment.
  if (!old(await linkedFromTextInSlices()).length) return result
  for (const row of old(linkedFromText())) {
    // Attached since the list was read: it stays.
    if (
      !db
        .select({ id: a.id })
        .from(a)
        .where(and(eq(a.id, row.id), loose()))
        .get()
    )
      continue
    try {
      await store.delete(row.storedAs)
      removeCopies(row.storedAs)
    } catch (err) {
      result.failed++
      console.error(
        `unattached upload ${row.id} (${row.storedAs}) not deleted, kept for the next run:`,
        err instanceof Error ? err.message : err,
      )
      continue
    }
    const gone = db
      .delete(a)
      .where(and(eq(a.id, row.id), loose()))
      .run()
    if (!gone.changes) console.error(`upload ${row.id} was attached while its file was being deleted`)
    result.deleted++
    result.bytes += row.size
  }
  if (result.deleted || result.failed)
    console.log(
      `unattached uploads: deleted ${result.deleted} (${result.bytes} bytes), ${result.failed} failed`,
    )
  return result
}

let running: Promise<SweepResult> | null = null

/** Deletes the unattached uploads older than a day. One run at a time: a second call shares the first. */
export function deleteUnattachedUploads(opts: { store?: FileStore; now?: number } = {}) {
  return (running ??= sweep(opts.store ?? fileStore, opts.now ?? Date.now()).finally(() => {
    running = null
  }))
}

/**
 * The files of uploads a delete is about to remove with their rows (a post, a reply, a ticket, a project):
 * the file goes first, as the sweep does, so a store that refuses keeps the rows and the files, and the
 * delete can be asked again. A copy on a shared bucket removes nothing (see `sharedBucket`).
 */
export async function removeFilesOf(rows: { storedAs: string }[], store: FileStore = fileStore) {
  if (sharedBucket(store)) return
  for (const row of rows) {
    await store.delete(row.storedAs)
    removeCopies(row.storedAs)
  }
}

/**
 * The replies under the posts of these tickets, at any depth. A delete of a ticket or project leaves their
 * rows (no cascade reaches them), so their files are found through them and removed with the ticket.
 */
export function repliesUnder(tickets: number[] | SQLWrapper) {
  return db
    .select({ id: schema.comments.id })
    .from(schema.comments)
    .where(
      and(
        eq(schema.comments.parentType, 'update'),
        inArray(
          schema.comments.parentId,
          db
            .select({ id: schema.updates.id })
            .from(schema.updates)
            .where(inArray(schema.updates.ticketId, tickets)),
        ),
      ),
    )
}

/** The comments under these review results, which no foreign key reaches either. */
export function commentsUnderReviews(reviews: SQL) {
  return db
    .select({ id: schema.comments.id })
    .from(schema.comments)
    .where(
      and(
        eq(schema.comments.parentType, 'review'),
        inArray(
          schema.comments.parentId,
          db.select({ id: schema.reviewResults.id }).from(schema.reviewResults).where(reviews),
        ),
      ),
    )
}

/** The files of a repo's own PR tickets, of the posts on them and of the replies under those: they go with its PR rows. */
export function prTicketFilesOf(repoId: number) {
  const prTickets = db
    .select({ id: schema.tickets.id })
    .from(schema.tickets)
    .where(
      inArray(
        schema.tickets.prId,
        db.select({ id: schema.prs.id }).from(schema.prs).where(eq(schema.prs.repoId, repoId)),
      ),
    )
  return db
    .select({ storedAs: a.storedAs })
    .from(a)
    .where(
      or(
        inArray(a.ticketId, prTickets),
        inArray(
          a.updateId,
          db
            .select({ id: schema.updates.id })
            .from(schema.updates)
            .where(inArray(schema.updates.ticketId, prTickets)),
        ),
        inArray(a.commentId, repliesUnder(prTickets)),
      ),
    )
    .all()
}

/** The hourly run in the background, first a minute after boot. Returns what stops it. */
export function startUploadSweep(store = fileStore) {
  if (sharedBucket(store)) return () => {}
  const run = () =>
    void deleteUnattachedUploads({ store }).catch((err) =>
      console.error('unattached uploads:', err instanceof Error ? err.message : err),
    )
  let every: NodeJS.Timeout | undefined
  const first = setTimeout(() => {
    run()
    every = setInterval(run, HOUR)
    every.unref()
  }, 60 * 1000)
  first.unref()
  return () => {
    clearTimeout(first)
    clearInterval(every)
  }
}

// The report collector: receives bug and crash reports from the desktop app and the board, keeps them for
// 30 days (and at most 500 MB), groups them, and shows the groups to the person behind a token. Plain Node:
// node:http for the server, node:sqlite for the store (Node 22.13 and later, no native build), no framework,
// so it fits in a 64 MB container. The format and the scrubber are the desktop app's own module
// (desktop/app/reports.mjs), copied into the image beside this file (Dockerfile).
//
// Endpoints (DEPLOY.md says how the page and the board use them):
//   POST /api/reports                     a report from an install (no token; limited per install and per address)
//   GET  /healthz                         liveness, no token
//   GET  /reports, /reports/:group        the page, behind the login form (POST /login); 500 groups at most
//   GET  /api/groups?announced=false&board=<id>  the board's job: groups not yet made into tickets for that board,
//                                         200 at most (Bearer token). `board` is the board's own id; without one the
//                                         single flag every older board shares is used
//   GET  /api/groups/:group               one group with its sample, for the board's ticket (Bearer token)
//   POST /api/groups/:group/announced?board=<id>  the board's job: the group has its ticket for that board (Bearer token)
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import {
  checkReport,
  groupKey,
  HOUR_MS,
  MAX_BODY_BYTES,
  REPORTS_PER_HOUR,
  reportTitle,
} from '../../desktop/app/reports.mjs'
import { detailPage, listPage, loginPage } from './pages.mjs'

export const DAY_MS = 24 * HOUR_MS
export const DEFAULT_RETENTION_DAYS = 30
export const DEFAULT_MAX_BYTES = 500 * 1024 * 1024
/** Most reports one address may send in an hour, whatever the install (the install's own limit is REPORTS_PER_HOUR). */
export const REPORTS_PER_IP_HOUR = 60
const SESSION_COOKIE = 'reports_session'
/** The most versions a group keeps, the latest ones (the store and the lists both). */
export const MAX_VERSIONS = 20
/**
 * The most groups the store keeps. A new group past it takes the place of the least recently seen one (its sample
 * goes with it). 20,000 samples of 4 KB are about 86 MB, inside the 500 MB cap.
 */
export const MAX_GROUPS = 20_000
/**
 * The most groups the page and the group list read at once, the most recently seen ones, under the 40 MB heap cap.
 * The page says how many of the store's groups it leaves out.
 */
export const LIST_GROUPS = 500
/** The most new groups one list of `announced=false` answers: the board's Bug Found job reads them a pass at a time. */
export const JOB_BATCH = 200
/**
 * How long the collector remembers the report ids it took (a report's `reportId`, see enqueue in the desktop module):
 * a day, far past a claim's stale window (ten minutes), so a report posted again after a lost claim is answered 202
 * without a second copy.
 */
export const ACCEPTED_KEEP_MS = DAY_MS
/** The most report ids the store remembers; past it the oldest go first. About 100 bytes each. */
export const MAX_ACCEPTED = 100_000
/**
 * The bytes a board's mark of a group counts in the cap: a flat figure for the row (its group id and board id, and
 * the index entry over them), so the cap sees every mark a board posts.
 */
export const MARK_BYTES = 80

/**
 * The collector's settings, from the environment only. REPORTS_PAGE_TOKEN is required and at least 32
 * characters; the error never shows it.
 * @param {Record<string, string | undefined>} env
 */
export function readConfig(env) {
  const pageToken = env.REPORTS_PAGE_TOKEN ?? ''
  if (!pageToken) throw new Error('REPORTS_PAGE_TOKEN is required: a secret of at least 32 characters')
  if (pageToken.length < 32) throw new Error('REPORTS_PAGE_TOKEN must be at least 32 characters')
  const whole = (raw, fallback) => {
    if (raw === undefined || raw.trim() === '') return fallback
    const n = Number(raw)
    if (!Number.isInteger(n) || n <= 0) throw new Error(`expected a whole number above 0, got "${raw}"`)
    return n
  }
  return {
    pageToken,
    port: whole(env.PORT, 8080),
    dataDir: env.DATA_DIR || './data',
    retentionDays: whole(env.REPORTS_RETENTION_DAYS, DEFAULT_RETENTION_DAYS),
    maxBytes: whole(env.REPORTS_MAX_BYTES, DEFAULT_MAX_BYTES),
  }
}

/**
 * A sliding-window counter per key: `allow` says whether a hit may be counted, and counts it when so. In
 * memory, which is right for the one process the collector runs as.
 * @param {number} max
 * @param {() => number} now
 */
export function limiter(max, now, cap = 50_000) {
  /** @type {Map<string, number[]>} */
  const hits = new Map()
  let sweepAt = 1024
  let lastSweep = -Infinity
  return {
    allow(key) {
      const t = now()
      // Keys whose hits have all aged out are dropped, and a new key is refused when the map is full, so the
      // addresses and installs seen in an hour cannot grow the map without bound.
      if (t - lastSweep >= 60_000 && (hits.size >= sweepAt || (!hits.has(key) && hits.size >= cap))) {
        lastSweep = t
        for (const [k, v] of hits) if (v.every((at) => t - at >= HOUR_MS)) hits.delete(k)
        sweepAt = Math.max(1024, hits.size * 2)
      }
      if (!hits.has(key) && hits.size >= cap) return false
      const list = (hits.get(key) ?? []).filter((at) => t - at < HOUR_MS)
      if (list.length >= max) {
        hits.set(key, list)
        return false
      }
      list.push(t)
      hits.set(key, list)
      return true
    },
  }
}

/** The most bytes of JSON a group keeps as its sample (the report the page and the board's ticket read). */
export const SAMPLE_MAX_BYTES = 4 * 1024

/**
 * The sample a group keeps: the report with its message and stack cut, and as many of its last log lines as fit
 * in SAMPLE_MAX_BYTES. The reports themselves are kept 30 days; a group keeps only this, for good.
 * @param {ReturnType<import('../../desktop/app/reports.mjs').buildReport>} report
 */
export function sampleOf(report) {
  let message = report.message.slice(0, 500)
  let stack = report.stack.slice(0, 1000)
  const make = (logLines) => ({ ...report, message, stack, logLines })
  const size = (value) => Buffer.byteLength(JSON.stringify(value))
  // Multi-byte text is longer in bytes than in characters: the text shrinks until the sample fits.
  while (size(make([])) > SAMPLE_MAX_BYTES && (stack || message)) {
    if (stack) stack = stack.slice(0, Math.floor(stack.length / 2))
    else message = message.slice(0, Math.floor(message.length / 2))
  }
  let lines = []
  for (const line of [...report.logLines].reverse()) {
    const next = [line, ...lines]
    if (size(make(next)) > SAMPLE_MAX_BYTES) break
    lines = next
  }
  return make(lines)
}

/** The collector's store: the reports (scrubbed, as they came) and one row per group, in node:sqlite. */
export function openStore(file, { maxGroups = MAX_GROUPS } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reports_received ON reports (received_at);
    CREATE TABLE IF NOT EXISTS accepted (
      report_id TEXT PRIMARY KEY,
      stored_id TEXT NOT NULL,
      received_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS accepted_received ON accepted (received_at);
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      count INTEGER NOT NULL,
      versions TEXT NOT NULL,
      announced INTEGER NOT NULL DEFAULT 0,
      sample TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS board_announced (
      group_id TEXT NOT NULL,
      board TEXT NOT NULL,
      PRIMARY KEY (group_id, board)
    );
  `)
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  // The page's "on the board": the single flag, or any board's own mark (see markAnnounced).
  const ANY_BOARD = '(announced = 1 OR EXISTS (SELECT 1 FROM board_announced WHERE group_id = groups.id))'

  /** A group as the lists show it: no sample, so a long list of groups stays small in memory. */
  const summary = (row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    count: row.count,
    firstSeen: new Date(row.first_seen).toISOString(),
    lastSeen: new Date(row.last_seen).toISOString(),
    versions: JSON.parse(row.versions).slice(-MAX_VERSIONS),
    announced: row.announced === 1,
  })
  /** One group with its sample, read one at a time (the detail page, the board's ticket). */
  const detail = (row) => ({ ...summary(row), sample: JSON.parse(row.sample) })
  /** The bytes the groups keep: their titles, version lists and samples, and each board's mark of a group. */
  const groupBytes = () =>
    one(
      `SELECT COALESCE(SUM(LENGTH(CAST(title AS BLOB)) + LENGTH(CAST(versions AS BLOB)) + LENGTH(CAST(sample AS BLOB))), 0)
        + ${MARK_BYTES} * (SELECT COUNT(*) FROM board_announced) AS bytes FROM groups`,
    ).bytes

  return {
    /**
     * Keeps a checked report: its row, and its group's count, first and last seen and versions. A report whose id
     * was taken before is not kept again: the answer is the id it was kept under, with `duplicate` set.
     */
    insert(report, receivedAt) {
      const group = groupKey(report)
      db.exec('BEGIN IMMEDIATE')
      try {
        // Ids past their day are forgotten first, so a report that comes back after it is kept again.
        run('DELETE FROM accepted WHERE received_at < ?', receivedAt - ACCEPTED_KEEP_MS)
        if (report.reportId) {
          const seen = one('SELECT stored_id FROM accepted WHERE report_id = ?', report.reportId)
          if (seen) {
            db.exec('COMMIT')
            return { id: seen.stored_id, group, duplicate: true }
          }
        }
        const id = randomUUID()
        const body = JSON.stringify(report)
        const sample = JSON.stringify(sampleOf(report))
        run(
          'INSERT INTO reports (id, group_id, received_at, bytes, body) VALUES (?, ?, ?, ?, ?)',
          id,
          group,
          receivedAt,
          Buffer.byteLength(body),
          body,
        )
        const row = one('SELECT * FROM groups WHERE id = ?', group)
        if (row) {
          // The report's version goes last, so the list keeps the versions seen most recently.
          const versions = JSON.parse(row.versions).filter((v) => v !== report.version)
          versions.push(report.version)
          run(
            'UPDATE groups SET count = count + 1, last_seen = ?, versions = ?, sample = ? WHERE id = ?',
            Math.max(row.last_seen, receivedAt),
            JSON.stringify(versions.slice(-MAX_VERSIONS)),
            sample,
            group,
          )
        } else {
          for (let n = one('SELECT COUNT(*) AS n FROM groups').n; n >= maxGroups; n--) {
            // The boards' marks of the group go with it, so a group that comes back is new to every board again.
            run(
              'DELETE FROM board_announced WHERE group_id IN (SELECT id FROM groups ORDER BY last_seen LIMIT 1)',
            )
            run('DELETE FROM groups WHERE id = (SELECT id FROM groups ORDER BY last_seen LIMIT 1)')
          }
          run(
            'INSERT INTO groups (id, kind, title, first_seen, last_seen, count, versions, sample) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
            group,
            report.kind,
            reportTitle(report),
            receivedAt,
            receivedAt,
            JSON.stringify([report.version]),
            sample,
          )
        }
        if (report.reportId) {
          run(
            'INSERT INTO accepted (report_id, stored_id, received_at) VALUES (?, ?, ?)',
            report.reportId,
            id,
            receivedAt,
          )
          const excess = one('SELECT COUNT(*) AS n FROM accepted').n - MAX_ACCEPTED
          if (excess > 0)
            run(
              'DELETE FROM accepted WHERE report_id IN (SELECT report_id FROM accepted ORDER BY received_at LIMIT ?)',
              excess,
            )
        }
        db.exec('COMMIT')
        return { id, group, duplicate: false }
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
    },
    /**
     * The groups, newest first, without samples, at most `limit` of them. `announced` true: the groups made into
     * tickets. `announced` false: the crash groups not yet made into tickets. A bug report is never ticketed (the
     * board's Bug Found job reads only these), so it is left out here, where it could push a crash group out of the
     * limit.
     * With a `board` id, the same lists are read through that board's own marks (see markAnnounced), and each group's
     * `announced` says whether that board has it. Without one, the filter reads the single flag every board before
     * them shared; a list with no filter (the page's, and the group's own read) says a group is announced when the
     * single flag or any board's mark says so.
     */
    groups(announced = null, limit = LIST_GROUPS, board = null) {
      if (board !== null) {
        const mine = 'EXISTS (SELECT 1 FROM board_announced WHERE group_id = groups.id AND board = ?)'
        const where =
          announced === null ? '' : announced ? `WHERE ${mine}` : `WHERE NOT ${mine} AND kind = 'crash'`
        const params = announced === null ? [board, limit] : [board, board, limit]
        const sql = `SELECT id, kind, title, first_seen, last_seen, count, versions, ${mine} AS announced FROM groups ${where} ORDER BY last_seen DESC LIMIT ?`
        return all(sql, ...params).map(summary)
      }
      const columns = 'SELECT id, kind, title, first_seen, last_seen, count, versions, announced FROM groups'
      const rows =
        announced === null
          ? all(
              `SELECT id, kind, title, first_seen, last_seen, count, versions, ${ANY_BOARD} AS announced FROM groups ORDER BY last_seen DESC LIMIT ?`,
              limit,
            )
          : announced
            ? all(`${columns} WHERE announced = 1 ORDER BY last_seen DESC LIMIT ?`, limit)
            : all(`${columns} WHERE announced = 0 AND kind = 'crash' ORDER BY last_seen DESC LIMIT ?`, limit)
      return rows.map(summary)
    },
    /** How many groups the store keeps, whatever a list shows. */
    groupCount: () => one('SELECT COUNT(*) AS n FROM groups').n,
    /** One group with its sample, or null. */
    group: (id) => {
      const row = one(
        `SELECT id, kind, title, first_seen, last_seen, count, versions, sample, ${ANY_BOARD} AS announced FROM groups WHERE id = ?`,
        id,
      )
      return row ? detail(row) : null
    },
    /**
     * The group has its ticket: for the board named by `board`, or for every board that sends no id (the single flag).
     * Returns false when there is no such group.
     */
    markAnnounced(id, board = null) {
      if (board === null) return run('UPDATE groups SET announced = 1 WHERE id = ?', id).changes > 0
      if (!one('SELECT id FROM groups WHERE id = ?', id)) return false
      run('INSERT OR IGNORE INTO board_announced (group_id, board) VALUES (?, ?)', id, board)
      return true
    },
    /** Deletes the reports received before `before`. */
    deleteOlderThan(before) {
      return run('DELETE FROM reports WHERE received_at < ?', before).changes
    },
    /**
     * Deletes the oldest reports, one at a time, until the reports, the groups and the boards' marks together are at
     * most `max`. The groups are kept whatever the cap: when they alone are over it, every report and every mark goes
     * and they stay. A mark that goes is only a board's record that it has the group's ticket: the board keeps its own
     * list of the tickets it made, so it makes no second ticket, and it posts the mark again on its next pass.
     */
    trimTo(max) {
      let { bytes } = one('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM reports')
      bytes += groupBytes()
      let removed = 0
      while (bytes > max) {
        const oldest = all('SELECT id, bytes FROM reports ORDER BY received_at LIMIT 100')
        if (oldest.length === 0) break
        for (const row of oldest) {
          if (bytes <= max) break
          run('DELETE FROM reports WHERE id = ?', row.id)
          bytes -= row.bytes
          removed++
        }
      }
      while (bytes > max) {
        const oldest = all('SELECT rowid AS mark FROM board_announced ORDER BY rowid LIMIT 100')
        if (oldest.length === 0) break
        for (const row of oldest) {
          if (bytes <= max) break
          run('DELETE FROM board_announced WHERE rowid = ?', row.mark)
          bytes -= MARK_BYTES
        }
      }
      return removed
    },
    stats() {
      const r = one('SELECT COUNT(*) AS reports, COALESCE(SUM(bytes), 0) AS bytes FROM reports')
      const g = one('SELECT COUNT(*) AS groups FROM groups')
      return { reports: r.reports, bytes: r.bytes, groups: g.groups, groupBytes: groupBytes() }
    },
    close: () => db.close(),
  }
}

/** A board's id: 32 lowercase hex characters, made once by the board and kept in its data folder. */
const BOARD_ID = /^[0-9a-f]{32}$/

/**
 * The board id a request names in `board`: null when it names none (an empty value counts as none, and the request
 * keeps the single flag), false when what it names is not a board id.
 * @param {URL} url
 */
const boardOf = (url) => {
  const raw = url.searchParams.get('board') ?? ''
  if (raw === '') return null
  return BOARD_ID.test(raw) ? raw : false
}

const digest = (text) => createHash('sha256').update(text).digest()
/** Equal text, compared in constant time (both sides hashed to one length). */
const same = (a, b) => timingSafeEqual(digest(a), digest(b))

/**
 * The collector: its request handler, the store and the retention sweep. Nothing runs on a timer here (the
 * entry point, server.mjs, sweeps); tests call `sweep` on a fake clock.
 * @param {{ dataDir: string, pageToken: string, now?: () => number, retentionDays?: number,
 *   maxBytes?: number }} opts
 */
export function createCollector({
  dataDir,
  pageToken,
  now = Date.now,
  retentionDays = DEFAULT_RETENTION_DAYS,
  maxBytes = DEFAULT_MAX_BYTES,
}) {
  const store = openStore(path.join(dataDir, 'reports.db'))
  const perInstall = limiter(REPORTS_PER_HOUR, now)
  const perIp = limiter(REPORTS_PER_IP_HOUR, now)
  // The session the login form sets: a keyed hash of the token, never the token itself.
  const session = createHmac('sha256', pageToken).update('reports-session').digest('hex')

  const sweep = () => {
    const removed = store.deleteOlderThan(now() - retentionDays * DAY_MS)
    return removed + store.trimTo(maxBytes)
  }

  const send = (res, status, body, headers = {}) => {
    const isText = typeof body === 'string'
    res.writeHead(status, {
      'content-type': headers['content-type'] ?? (isText ? 'text/html; charset=utf-8' : 'application/json'),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
      ...headers,
    })
    res.end(isText ? body : JSON.stringify(body))
  }

  /** The body as text, or null when it is over the limit (the request is then answered 413 and closed). */
  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          resolve(null)
          req.removeAllListeners('data')
          req.resume()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', () => resolve(''))
    })

  const ipOf = (req) => {
    // Behind the proxy, the last address it added is the client's own.
    const forwarded = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')
      .pop()
      ?.trim()
    return forwarded || req.socket.remoteAddress || 'unknown'
  }

  const cookies = (req) =>
    Object.fromEntries(
      String(req.headers.cookie ?? '')
        .split(';')
        .map((part) => part.trim().split('='))
        .filter((p) => p.length >= 2)
        .map(([k, ...v]) => [k, v.join('=')]),
    )

  const bearerOk = (req) => {
    const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))
    return m !== null && same(m[1], pageToken)
  }
  const sessionOk = (req) => {
    const value = cookies(req)[SESSION_COOKIE]
    return value !== undefined && same(value, session)
  }

  const route = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://collector')
    const { pathname } = url
    const method = req.method ?? 'GET'

    if (method === 'GET' && pathname === '/healthz') return send(res, 200, { ok: true })

    if (method === 'POST' && pathname === '/api/reports') {
      if (Number(req.headers['content-length'] ?? 0) > MAX_BODY_BYTES)
        return send(res, 413, { error: 'a report is at most 64 KB' }, { connection: 'close' })
      // The address's limit comes before its body is read: an address over its hour holds no body in memory, and
      // costs no scrubbing. Each request is counted when it starts. Its unread body is not taken: the connection closes.
      if (!perIp.allow(ipOf(req)))
        return send(
          res,
          429,
          { error: `at most ${REPORTS_PER_IP_HOUR} reports an hour from one address` },
          { connection: 'close' },
        )
      const text = await readBody(req)
      if (text === null)
        return send(res, 413, { error: 'a report is at most 64 KB' }, { connection: 'close' })
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        return send(res, 400, { error: 'the body is not JSON' })
      }
      // The install's own limit counts the install id the body names (a body without one is refused below).
      // Only an id of the install's form is counted: any longer string would be kept as a key of the limiter.
      const install = typeof parsed?.installId === 'string' ? parsed.installId : ''
      if (/^[0-9a-f]{32}$/.test(install) && !perInstall.allow(install))
        return send(res, 429, { error: `at most ${REPORTS_PER_HOUR} reports an hour from one install` })
      const checked = checkReport(parsed)
      if (!checked.ok) return send(res, checked.status, { error: checked.error })
      const { id } = store.insert(checked.report, now())
      // The cap is kept on every write, not only at the hourly sweep: a flood between sweeps cannot pass it.
      store.trimTo(maxBytes)
      return send(res, 202, { id })
    }

    if (method === 'GET' && pathname === '/api/groups') {
      if (!bearerOk(req)) return send(res, 401, { error: 'the token is needed' })
      const announced = url.searchParams.get('announced')
      const filter = announced === 'false' ? false : announced === 'true' ? true : null
      const board = boardOf(url)
      if (board === false) return send(res, 400, { error: 'the board id is 32 lowercase hex characters' })
      return send(res, 200, store.groups(filter, filter === false ? JOB_BATCH : LIST_GROUPS, board))
    }

    const one = /^\/api\/groups\/([0-9a-f]{16})$/.exec(pathname)
    if (method === 'GET' && one) {
      if (!bearerOk(req)) return send(res, 401, { error: 'the token is needed' })
      const group = store.group(one[1])
      if (!group) return send(res, 404, { error: 'no such group' })
      return send(res, 200, group)
    }

    const mark = /^\/api\/groups\/([0-9a-f]{16})\/announced$/.exec(pathname)
    if (method === 'POST' && mark) {
      if (!bearerOk(req)) return send(res, 401, { error: 'the token is needed' })
      const board = boardOf(url)
      if (board === false) return send(res, 400, { error: 'the board id is 32 lowercase hex characters' })
      if (!store.markAnnounced(mark[1], board)) return send(res, 404, { error: 'no such group' })
      // A mark is bytes too: the cap is kept on it as on every report, not only at the hourly sweep.
      store.trimTo(maxBytes)
      res.writeHead(204, { 'cache-control': 'no-store' })
      return res.end()
    }

    if (method === 'POST' && pathname === '/login') {
      const form = new URLSearchParams(String((await readBody(req)) ?? ''))
      const given = form.get('token') ?? ''
      if (!same(given, pageToken)) return send(res, 401, loginPage({ failed: true }))
      return send(res, 303, '', {
        location: '/reports',
        'set-cookie': `${SESSION_COOKIE}=${session}; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=2592000`,
      })
    }

    if (method === 'POST' && pathname === '/logout') {
      return send(res, 303, '', {
        location: '/reports',
        'set-cookie': `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Secure; Path=/; Max-Age=0`,
      })
    }

    if (method === 'GET' && (pathname === '/reports' || pathname === '/reports/')) {
      if (!sessionOk(req)) return send(res, 200, loginPage({}))
      return send(res, 200, listPage(store.groups(null), store.groupCount()))
    }

    const detail = /^\/reports\/([0-9a-f]{16})$/.exec(pathname)
    if (method === 'GET' && detail) {
      if (!sessionOk(req)) return send(res, 200, loginPage({}))
      const group = store.group(detail[1])
      if (!group) return send(res, 404, '<!doctype html><title>Not found</title><p>No such group.</p>')
      return send(res, 200, detailPage(group))
    }

    return send(res, 404, { error: 'not found' })
  }

  return {
    handle(req, res) {
      route(req, res).catch(() => {
        if (!res.headersSent) send(res, 500, { error: 'the collector failed to answer' })
      })
    },
    sweep,
    stats: () => store.stats(),
    store,
    close: () => store.close(),
  }
}

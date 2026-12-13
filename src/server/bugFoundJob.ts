import { eq } from 'drizzle-orm'
import fs from 'node:fs'
import path from 'node:path'

import * as shared from '../../desktop/app/reports.mjs'
import { db, schema } from '#/db'
import { config } from './config'
import { collectorUrl, flushReports, reportsSettings } from './bugReports'
import * as features from './features'

// The Bug Found job (README: "Bug and crash reports"): with the switch on and a collector and its token configured,
// each group the collector has that is not yet a ticket becomes one ticket in the project's Bug Found stage (tagged
// Bug), and the collector is told the group has its ticket. A group already ticketed is never ticketed twice, even
// when the announce failed: the ids of the groups made into tickets are kept in the data folder.

/** How often the job looks at the collector: every ten minutes. */
export const BUG_FOUND_EVERY_MS = 10 * 60 * 1000
/** The name tickets from the job are created under. */
const ACTOR = 'reports'
const GROUP_ID = /^[0-9a-f]{16}$/
const TIMEOUT_MS = 15_000

export interface BugFoundRun {
  state: 'off' | 'unconfigured' | 'unreachable' | 'no-project' | 'done'
  created: number
  announced: number
  error?: string
}

/** The collector's group as the job reads it (the page's fields, from /api/groups). */
interface Group {
  id: string
  kind: string
  title: string
  count: number
  firstSeen: string
  lastSeen: string
  versions: string[]
  sample: { stack?: string; os?: string; glibc?: string | null; mode?: string }
}

const ticketedFile = () => path.join(config.dataDir, 'reports', 'ticketed.json')

function readTicketed(): string[] {
  try {
    const list: unknown = JSON.parse(fs.readFileSync(ticketedFile(), 'utf8'))
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function writeTicketed(ids: string[]) {
  fs.mkdirSync(path.dirname(ticketedFile()), { recursive: true })
  fs.writeFileSync(ticketedFile(), `${JSON.stringify(ids)}\n`)
}

/** The project whose Bug Found stage a group's ticket goes to: the first one that has such a stage. */
function bugFoundProject(): number | null {
  const row = db
    .select({ projectId: schema.stages.projectId })
    .from(schema.stages)
    .where(eq(schema.stages.key, 'bug_found'))
    .orderBy(schema.stages.projectId)
    .limit(1)
    .get()
  return row?.projectId ?? null
}

/** The ticket's body: what the group is, in a few lines, and the scrubbed sample stack. */
function bodyOf(group: Group): string {
  const scrub = shared.scrubText
  const stack = scrub(group.sample.stack ?? '').slice(0, 4000)
  const system = [group.sample.os, group.sample.glibc ? `glibc ${group.sample.glibc}` : null]
    .filter(Boolean)
    .join(', ')
  return [
    `${group.count} ${group.count === 1 ? 'report' : 'reports'} from people who turned reports on.`,
    '',
    `- First seen: ${group.firstSeen}`,
    `- Last seen: ${group.lastSeen}`,
    `- Versions: ${group.versions.join(', ')}`,
    `- System: ${system || 'unknown'}`,
    `- Mode: ${group.sample.mode ?? 'unknown'}`,
    '',
    'Sample stack:',
    '',
    '```',
    stack || '(no stack)',
    '```',
  ].join('\n')
}

/**
 * One pass of the job: sends what waits in the outbox, reads the new groups, makes their tickets and announces
 * them. Never throws: a collector that cannot be reached is reported, and the next pass tries again.
 */
export async function runBugFound(opts: { fetch?: typeof fetch; now?: number } = {}): Promise<BugFoundRun> {
  const run = (state: BugFoundRun['state'], error?: string): BugFoundRun => ({
    state,
    created: 0,
    announced: 0,
    ...(error ? { error } : {}),
  })
  if (!reportsSettings().enabled) return run('off')
  const url = collectorUrl()
  const token = process.env.REPORTS_TOKEN?.trim() ?? ''
  if (!url || !token) return run('unconfigured', 'REPORTS_URL and REPORTS_TOKEN must both be set')
  const fetchImpl = opts.fetch ?? fetch
  await flushReports({ fetch: fetchImpl, now: opts.now })

  let groups: Group[]
  try {
    const res = await fetchImpl(`${url}/api/groups?announced=false`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) return run('unreachable', `the collector answered ${res.status}`)
    const body: unknown = await res.json()
    if (!Array.isArray(body)) return run('unreachable', 'the collector sent no list of groups')
    groups = body.filter((g): g is Group => typeof g?.id === 'string' && GROUP_ID.test(g.id))
  } catch {
    return run('unreachable', 'the collector could not be reached')
  }

  const projectId = bugFoundProject()
  if (projectId === null) return run('no-project', 'no project has a Bug Found stage')

  let created = 0
  let announced = 0
  const ticketed = readTicketed()
  for (const group of groups) {
    if (!ticketed.includes(group.id)) {
      features.createTicket(
        projectId,
        {
          title: shared.scrubText(group.title).slice(0, 200),
          body: bodyOf(group),
          status: 'bug_found',
          tags: ['Bug'],
        },
        ACTOR,
      )
      ticketed.push(group.id)
      writeTicketed(ticketed)
      created++
    }
    try {
      const res = await fetchImpl(`${url}/api/groups/${group.id}/announced`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (res.ok) announced++
    } catch {
      // Not announced: the group is still new to the collector, and the next pass announces it.
    }
  }
  return { state: 'done', created, announced }
}

/** Starts the job: the first pass a minute after the start, then every ten minutes. Returns the stop function. */
export function startBugFoundJob(): () => void {
  const run = () =>
    void runBugFound().catch((err: unknown) =>
      console.error('bug found job:', err instanceof Error ? err.message : err),
    )
  let every: ReturnType<typeof setInterval> | undefined
  const first = setTimeout(() => {
    run()
    every = setInterval(run, BUG_FOUND_EVERY_MS)
    every.unref()
  }, 60_000)
  first.unref()
  return () => {
    clearTimeout(first)
    if (every) clearInterval(every)
  }
}

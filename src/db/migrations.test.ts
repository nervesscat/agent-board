import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { afterAll, describe, expect, it } from 'vitest'

import { applyMigrations, MIGRATIONS_SEEN, upgradeLegacyMarker } from './migrate'

import { customSource, readCustomWorkflows, readProjectTweaks, resolveWorkflow } from '#/lib/workflow'

/**
 * Migrations that move data, run against a database that has rows: migrate a fresh one up to the
 * migration before, write rows the way the board wrote them then, and apply the rest.
 */

const folder = path.resolve('drizzle')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-migrations-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** A copy of ./drizzle that stops at `lastTag`: what a board on that migration had applied. */
function migrationsUpTo(lastTag: string) {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
  const end = journal.entries.findIndex((e) => e.tag === lastTag)
  expect(end).toBeGreaterThanOrEqual(0)
  const dir = fs.mkdtempSync(path.join(tmp, 'drizzle-'))
  fs.mkdirSync(path.join(dir, 'meta'))
  const entries = journal.entries.slice(0, end + 1)
  for (const e of entries) fs.copyFileSync(path.join(folder, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`))
  fs.writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }))
  return dir
}

function databaseAt(lastTag: string, file = ':memory:') {
  const sqlite = new Database(file)
  sqlite.pragma('foreign_keys = ON')
  migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo(lastTag) })
  return sqlite
}

/**
 * The migrations before 20261230024348_keep_saved_review_rounds, which writes a number into saved rounds: the tests that
 * compare the workflow columns byte for byte with what an earlier migration left stop there.
 */
const beforeRoundsKept = migrationsUpTo('20261229124753_striped_vivisector')

const columns = (sqlite: Database.Database, table: string) =>
  (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)

/** A row as the board reads it now: the columns a later migration drops are left out. */
const withoutDropped = ({
  resume_note: _n,
  resume_at: _a,
  resume_by: _b,
  resume_sha: _s,
  handoff: _h,
  ...rest
}: Record<string, unknown>) => rest

/** The principal kind column (added by 20261203205351_project_principal_kind): older migrations compare rows without it. */
const withoutPrincipal = (rows: unknown[]) =>
  (rows as Record<string, unknown>[]).map(({ principal_kind: _p, ...rest }) => rest)

/**
 * The run facts columns (the CLI, and where the model, the effort and the CLI came from) came with the migration
 * 20261222105034_run_facts_cli_source: no event or report that existed had any, so they are '' on every one. The
 * rows the earlier migrations are checked against are compared without them.
 */
const withoutRunFacts = (rows: unknown[]) =>
  (rows as Record<string, unknown>[]).map(
    ({ cli: _c, model_source: _m, effort_source: _e, cli_source: _s, ...rest }) => rest,
  )

/**
 * Tickets gained closed_by_approval in 0056, workflow_preset in 0065, merged_at in 0067 and folder_id in
 * 20261203165811_project_folders: no ticket that existed had closed on an approval, named a workflow, had a
 * merge time stored or named a folder, so the columns are 0 and null on every one, and the other columns are
 * compared as they were.
 */
function ticketsAsTheyWere(rows: Record<string, unknown>[]) {
  // Before those migrations the table has no such columns: the rows are compared as they are.
  if (!rows.length) return rows
  const first = rows[0]!
  if ('closed_by_approval' in first) expect(rows.map((r) => r.closed_by_approval)).toEqual(rows.map(() => 0))
  if ('workflow_preset' in first) expect(rows.map((r) => r.workflow_preset)).toEqual(rows.map(() => null))
  if ('merged_at' in first) expect(rows.map((r) => r.merged_at)).toEqual(rows.map(() => null))
  if ('folder_id' in first) expect(rows.map((r) => r.folder_id)).toEqual(rows.map(() => null))
  return rows.map(
    ({ closed_by_approval: _c, workflow_preset: _w, merged_at: _m, folder_id: _f, ...rest }) => rest,
  )
}

/**
 * Ticket events gained the run's model and effort, and the kinds of a stage move's stages, in 0068: no event
 * that existed was a run's hand-off or span start with one, nor a move with kinds, so these are '' on every one,
 * and the other columns are compared as they were.
 */
function eventsAsTheyWere(rows: Record<string, unknown>[]) {
  if (!rows.length) return rows
  if ('model' in rows[0]!) expect(rows.map((r) => [r.model, r.effort])).toEqual(rows.map(() => ['', '']))
  if ('from_kind' in rows[0]!)
    expect(rows.map((r) => [r.from_kind, r.to_kind])).toEqual(rows.map(() => ['', '']))
  return rows.map(({ model: _m, effort: _e, from_kind: _fk, to_kind: _tk, ...rest }) => rest)
}

/**
 * Projects gained kinds in 0055, the resume command and its time limit in 0061, the workflow columns in 0065,
 * the project's own workflows in 0066, the resume template in 0069 and the tag map in
 * 20261202132614_workflow_tags: every project that existed is software, follows the Standard workflow, has no
 * tweaks, no workflows of its own, no template and no tag map; the other columns are compared as they were.
 */
function projectsAsTheyWere(rows: Record<string, unknown>[]) {
  for (const row of rows) {
    if ('kinds' in row) expect(row.kinds).toBe('["software"]')
    if ('workflow_preset' in row) expect(row.workflow_preset).toBe('standard')
    if ('workflow_tweaks' in row) expect(row.workflow_tweaks).toBeNull()
    // 0066 added the project's own workflows: none on a project that existed.
    if ('workflow_custom' in row) expect(row.workflow_custom).toBeNull()
    if ('waiting_long_days' in row) expect(row.waiting_long_days).toBe(3)
    if ('workflow_tags' in row) expect(row.workflow_tags).toBeNull()
  }
  return rows.map(
    ({
      kinds: _k,
      workflow_preset: _p,
      workflow_tweaks: _t,
      resume_template: _rt,
      resume_template_by: _rb,
      resume_template_at: _ra,
      workflow_custom: _c,
      resume_command: _rc,
      resume_timeout_minutes: _rto,
      waiting_long_days: _w,
      workflow_tags: _g,
      ...rest
    }) => rest,
  )
}

/**
 * Posts gained answer_delivered in 0057 (no answer had reached an agent by it, so the column is '' on every one) and
 * first_decided_at with 20261225183447 (nothing is written for the answers given before, so it is null on every one).
 * The other columns are compared as they were.
 */
function updatesWithDelivered(all: Record<string, unknown>[]) {
  const rows = all.map(({ first_decided_at: first, ...rest }) => {
    expect(first ?? null).toBeNull()
    return rest
  })
  // Before 0057 the table has no such column: the rows are compared as they are.
  if (!rows.length || !('answer_delivered' in rows[0]!)) return rows
  expect(rows.map((r) => r.answer_delivered)).toEqual(rows.map(() => ''))
  return rows.map(({ answer_delivered: _d, ...rest }) => rest)
}

/**
 * The needs of a database migrated past 0063: each has the columns it added, `auto` (0: written before the
 * board added any) and `held` (empty), and the other columns are compared as they were.
 */
function needsWithAutoColumns(rows: Record<string, unknown>[]) {
  // Before 0063 the table has no such columns: the rows are compared as they are.
  if (!rows.length || !('auto' in rows[0]!)) return rows
  expect(rows.map((r) => [r.auto, r.held])).toEqual(rows.map(() => [0, '']))
  return rows.map(({ auto: _a, held: _h, ...rest }) => rest)
}

describe('0023_daily_reports_and_shifts', () => {
  it('turns the daily summaries into report versions and the due time into the shift end', () => {
    const sqlite = databaseAt('0022_pr_review_stages')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const a = project('a')
    const b = project('b')
    const c = project('c')
    const d = project('d')

    const setting = sqlite.prepare(
      'INSERT INTO report_settings (project_id, prompt, cadence, due_time) VALUES (?, ?, ?, ?)',
    )
    setting.run(a, 'By the hour.', 'daily', '18:00')
    setting.run(b, '', 'weekly', null)
    // A due time before the default shift start: the shift starts at midnight instead.
    setting.run(c, '', 'daily', '08:30')

    const summary = sqlite.prepare(
      'INSERT INTO daily_summaries (project_id, date, author, body, createdAt) VALUES (?, ?, ?, ?, ?)',
    )
    // Inserted out of time order: the versions still come out oldest first.
    summary.run(a, '2026-10-05', 'claude', 'second on the 5th', '2026-10-05T18:00:00.000Z')
    summary.run(a, '2026-10-05', 'enrique', 'first on the 5th', '2026-10-05T09:00:00.000Z')
    summary.run(a, '2026-10-04', 'claude', 'the 4th', '2026-10-04T17:00:00.000Z')
    summary.run(d, '2026-10-06', 'codex', 'project d', '2026-10-06T12:00:00.000Z')
    // Board-wide: no project to keep it under.
    summary.run(null, '2026-10-05', 'claude', 'everything', '2026-10-05T20:00:00.000Z')

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const reports = sqlite
      .prepare('SELECT project_id, cadence, period, body, author, createdAt FROM reports ORDER BY id')
      .all()
    expect(reports).toEqual([
      {
        project_id: a,
        cadence: 'daily',
        period: '2026-10-04',
        body: 'the 4th',
        author: 'claude',
        createdAt: '2026-10-04T17:00:00.000Z',
      },
      {
        project_id: a,
        cadence: 'daily',
        period: '2026-10-05',
        body: 'first on the 5th',
        author: 'enrique',
        createdAt: '2026-10-05T09:00:00.000Z',
      },
      {
        project_id: a,
        cadence: 'daily',
        period: '2026-10-05',
        body: 'second on the 5th',
        author: 'claude',
        createdAt: '2026-10-05T18:00:00.000Z',
      },
      {
        project_id: d,
        cadence: 'daily',
        period: '2026-10-06',
        body: 'project d',
        author: 'codex',
        createdAt: '2026-10-06T12:00:00.000Z',
      },
    ])
    expect(() => sqlite.prepare('SELECT * FROM daily_summaries').all()).toThrow(/no such table/)

    const settings = sqlite
      .prepare(
        'SELECT project_id, prompt, template, shift_start, shift_end, workdays, alert_minutes FROM report_settings ORDER BY project_id',
      )
      .all()
    expect(settings).toEqual([
      {
        project_id: a,
        prompt: 'By the hour.',
        template: '',
        shift_start: '09:00',
        shift_end: '18:00',
        workdays: '[1,2,3,4,5]',
        alert_minutes: 30,
      },
      {
        project_id: b,
        prompt: '',
        template: '',
        shift_start: '09:00',
        shift_end: '17:00',
        workdays: '[1,2,3,4,5]',
        alert_minutes: 30,
      },
      {
        project_id: c,
        prompt: '',
        template: '',
        shift_start: '00:00',
        shift_end: '08:30',
        workdays: '[1,2,3,4,5]',
        alert_minutes: 30,
      },
    ])
    expect(columns(sqlite, 'report_settings')).not.toContain('due_time')
    for (const table of ['report_settings_changes', 'origin_refs', 'origin_ref_moves'])
      expect(columns(sqlite, table).length).toBeGreaterThan(0)
    sqlite.close()
  })

  it('gives every due time the board took a shift that ends after it starts', () => {
    const sqlite = databaseAt('0022_pr_review_stages')
    // Every HH:MM of a day, as the due time took them.
    const times = Array.from(
      { length: 24 * 60 },
      (_, m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`,
    )
    const project = sqlite.prepare('INSERT INTO projects (name) VALUES (?)')
    const setting = sqlite.prepare(
      'INSERT INTO report_settings (project_id, cadence, due_time) VALUES (?, ?, ?)',
    )
    const ids = new Map<number, string>()
    for (const time of times) {
      const id = Number(project.run(`due ${time}`).lastInsertRowid)
      setting.run(id, 'daily', time)
      ids.set(id, time)
    }

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const shifts = sqlite.prepare('SELECT project_id, shift_start, shift_end FROM report_settings').all() as {
      project_id: number
      shift_start: string
      shift_end: string
    }[]
    expect(shifts).toHaveLength(times.length)
    const shiftOf = (time: string) => shifts.find((s) => ids.get(s.project_id) === time)
    for (const s of shifts) {
      const time = ids.get(s.project_id)!
      expect(s.shift_end > s.shift_start, `${time}: ${s.shift_start} to ${s.shift_end}`).toBe(true)
      // Due when it was, but for midnight, which is due a minute later.
      expect(s.shift_end, time).toBe(time === '00:00' ? '00:01' : time)
    }
    expect(shiftOf('00:00')).toMatchObject({ shift_start: '00:00', shift_end: '00:01' })
    expect(shiftOf('00:05')).toMatchObject({ shift_start: '00:00', shift_end: '00:05' })
    expect(shiftOf('09:00')).toMatchObject({ shift_start: '00:00', shift_end: '09:00' })
    expect(shiftOf('09:01')).toMatchObject({ shift_start: '09:00', shift_end: '09:01' })
    sqlite.close()
  })

  it('leaves a due time of midnight with settings the board saves again', async () => {
    // The board's own database, migrated as it starts: from 0022 with a due time of 00:00.
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-migrated-'))
    const sqlite = databaseAt('0022_pr_review_stages', path.join(dataDir, 'board.db'))
    const id = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('midnight').lastInsertRowid,
    )
    sqlite
      .prepare('INSERT INTO report_settings (project_id, prompt, cadence, due_time) VALUES (?, ?, ?, ?)')
      .run(id, 'Old prompt.', 'daily', '00:00')
    sqlite.close()
    process.env.DATA_DIR = dataDir
    const reports = await import('#/server/reports')

    // Changes that leave the shift alone: the prompt, an agent's template, the format.
    const prompt = () => reports.setReportSettings(id, { prompt: 'Say what got done.' }, 'enrique')
    expect(prompt).not.toThrow()
    expect(() =>
      reports.setReportSettings(id, { template: '## Done\n' }, 'claude', { agent: true }),
    ).not.toThrow()
    expect(() => reports.setReportSettings(id, { format: 'file' }, 'claude', { agent: true })).not.toThrow()
    expect(reports.getReportSettings(id)).toMatchObject({
      prompt: 'Say what got done.',
      format: 'file',
      shiftStart: '00:00',
      shiftEnd: '00:01',
    })
  })
})

describe('0027_relayed_decisions', () => {
  it('keeps the decided card, its reply and the other posts when the relay columns are added', () => {
    const sqlite = databaseAt('0026_task_blocked_tag')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('relay').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'Answer in the chat', 'claude').lastInsertRowid,
    )
    // A decision card with two options, which the human picked.
    const options = [{ label: 'Merge now' }, { label: 'Wait for the review', recommended: true }]
    const card = Number(
      sqlite
        .prepare(
          'INSERT INTO updates (ticket_id, author, body, progress, decision, decided_option, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          ticket,
          'claude',
          'Merge now or wait for the review?',
          0,
          JSON.stringify(options),
          1,
          'enrique',
          '2026-10-10T10:00:00.000Z',
        ).lastInsertRowid,
    )
    // The human's reply under the card: a child row through the comments table.
    sqlite
      .prepare('INSERT INTO comments (parent_type, parent_id, author, body) VALUES (?, ?, ?, ?)')
      .run('update', card, 'enrique', 'Decided: **Wait for the review**')
    const plain = Number(
      sqlite
        .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
        .run(ticket, 'claude', 'Pushed the branch.').lastInsertRowid,
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(
      sqlite
        .prepare('SELECT decision, decided_option, decided_by, decided_at FROM updates WHERE id = ?')
        .get(card),
    ).toEqual({
      decision: JSON.stringify(options),
      decided_option: 1,
      decided_by: 'enrique',
      decided_at: '2026-10-10T10:00:00.000Z',
    })
    expect(
      sqlite
        .prepare('SELECT author, body FROM comments WHERE parent_type = ? AND parent_id = ?')
        .all('update', card),
    ).toEqual([{ author: 'enrique', body: 'Decided: **Wait for the review**' }])
    expect(sqlite.prepare('SELECT body FROM updates WHERE id = ?').get(plain)).toEqual({
      body: 'Pushed the branch.',
    })
    // Every post, the two written before the migration included, reads '' for the relay.
    expect(sqlite.prepare('SELECT relayed_by, relayed_text FROM updates ORDER BY id').all()).toEqual([
      { relayed_by: '', relayed_text: '' },
      { relayed_by: '', relayed_text: '' },
    ])
    sqlite.close()
  })
})

describe('0028_task_complexity', () => {
  it('gives every existing ticket the level mid, keeps what refers to it, and refuses any other level', () => {
    const sqlite = databaseAt('0027_relayed_decisions')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const insert = sqlite.prepare(
      'INSERT INTO tickets (project_id, title, created_by, status) VALUES (?, ?, ?, ?)',
    )
    const older = Number(insert.run(project, 'before the column', 'enrique', 'todo').lastInsertRowid)
    const finished = Number(insert.run(project, 'finished', 'claude', 'done').lastInsertRowid)
    // The rows that refer to a ticket are kept by the migration: a table rebuild would cascade into them.
    sqlite.prepare('INSERT INTO tasks (ticket_id, text) VALUES (?, ?)').run(older, 'Implementation')

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(sqlite.prepare('SELECT id, complexity FROM tickets ORDER BY id').all()).toEqual([
      { id: older, complexity: 'mid' },
      { id: finished, complexity: 'mid' },
    ])
    expect(sqlite.prepare('SELECT text FROM tasks WHERE ticket_id = ?').all(older)).toEqual([
      { text: 'Implementation' },
    ])

    // A ticket written without the column reads mid; the table refuses any other level, case included.
    const added = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, 'new', 'claude')")
        .run(project).lastInsertRowid,
    )
    expect(sqlite.prepare('SELECT complexity FROM tickets WHERE id = ?').get(added)).toEqual({
      complexity: 'mid',
    })
    const setLevel = sqlite.prepare('UPDATE tickets SET complexity = ? WHERE id = ?')
    for (const level of ['extreme', 'High', ''])
      expect(() => setLevel.run(level, added)).toThrow(/CHECK constraint/)
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO tickets (project_id, title, created_by, complexity) VALUES (?, 'x', 'claude', 'extreme')",
        )
        .run(project),
    ).toThrow(/CHECK constraint/)
    for (const level of ['low', 'mid', 'high']) {
      setLevel.run(level, added)
      expect(sqlite.prepare('SELECT complexity FROM tickets WHERE id = ?').get(added)).toEqual({
        complexity: level,
      })
    }
    sqlite.close()
  })
})

describe('0029_ticket_pr_link', () => {
  it('adds the PR link column without rebuilding the tickets, so their tasks, posts and lanes stay', () => {
    const sqlite = databaseAt('0028_task_complexity')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const ticket = (title: string, parentId: number | null = null) =>
      Number(
        sqlite
          .prepare('INSERT INTO tickets (project_id, parent_id, title, created_by) VALUES (?, ?, ?, ?)')
          .run(project, parentId, title, 'enrique').lastInsertRowid,
      )
    const feature = ticket('feature')
    const lane = ticket('lane', feature)
    const daily = ticket('daily ticket')
    const step = Number(
      sqlite.prepare('INSERT INTO tasks (ticket_id, text, position) VALUES (?, ?, ?)').run(feature, 'step', 0)
        .lastInsertRowid,
    )
    sqlite
      .prepare('INSERT INTO tasks (ticket_id, parent_id, text, position) VALUES (?, ?, ?, ?)')
      .run(feature, step, 'subtask', 0)
    sqlite
      .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
      .run(feature, 'enrique', 'a post')
    sqlite
      .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
      .run(lane, 'claude', 'a lane post')

    const rows = () => ({
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
      tasks: sqlite
        .prepare(
          'SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks ORDER BY id',
        )
        .all(),
      updates: updatesWithDelivered(
        sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
      ),
    })
    const before = rows()
    expect(before.tickets).toHaveLength(3)
    expect(before.tasks).toHaveLength(2)
    expect(before.updates).toHaveLength(2)

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'tickets')).toContain('pr_id')
    const after = rows()
    // The same tickets, tasks and posts, row for row; the new column is empty on every ticket.
    expect(after.tickets.map((t) => t.id)).toEqual([feature, lane, daily])
    expect(after.tickets.map((t) => t.pr_id)).toEqual([null, null, null])
    // Every other column is what it was (toEqual leaves an undefined column out of the comparison).
    // Later migrations add the Merged phase marker and the place in the column: the rest of each ticket
    // is what it was.
    expect(
      ticketsAsTheyWere(after.tickets).map((t) =>
        withoutDropped({
          ...t,
          pr_id: undefined,
          merged_phase_checked: undefined,
          rank: undefined,
        }),
      ),
    ).toEqual(before.tickets.map(withoutDropped))
    expect(after.tasks).toEqual(before.tasks)
    // Later migrations add the posts' tab, summary, archive request and repo request columns: the rest of
    // each post is what it was.
    expect(
      after.updates.map(
        ({ tab: _t, summary: _s, summary_change: _c, archive_tickets: _a, repo_request: _r, ...rest }) =>
          withoutDropped(rest),
      ),
    ).toEqual(before.updates.map(withoutDropped))
    expect(sqlite.prepare('SELECT parent_id FROM tickets WHERE id = ?').get(lane)).toEqual({
      parent_id: feature,
    })
    sqlite.close()
  })
})

describe('0030_post_tabs_and_summary', () => {
  it('sorts every existing post into a tab of the feed by the rules a new post goes by, and changes nothing else', () => {
    const sqlite = databaseAt('0029_ticket_pr_link')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const ticket = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, 't', 'enrique')")
        .run(project).lastInsertRowid,
    )
    const actor = sqlite.prepare("INSERT INTO actors (name, kind, last_seen_at) VALUES (?, ?, '2026-10-01')")
    actor.run('enrique', 'human')
    actor.run('claude', 'agent')
    const insert = sqlite.prepare(
      `INSERT INTO updates (ticket_id, author, via, body, progress, handoff, decision, createdAt, edited_at)
       VALUES (@ticket, @author, @via, @body, @progress, @handoff, @decision, @at, @edited)`,
    )
    const post = (p: {
      author: string
      via?: string
      progress: number
      handoff?: number
      decision?: string
    }) =>
      Number(
        insert.run({
          ticket,
          via: '',
          handoff: 0,
          decision: null,
          body: `by ${p.author}`,
          at: '2026-10-10T10:00:00.000Z',
          edited: null,
          ...p,
        }).lastInsertRowid,
      )
    const progress = post({ author: 'claude', progress: 1 })
    const persona = post({ author: 'spec', via: 'claude', progress: 0 })
    const question = post({ author: 'claude', progress: 0 })
    const human = post({ author: 'enrique', progress: 1 })
    const humanNote = post({ author: 'enrique', progress: 1, handoff: 1 })
    const agentNote = post({ author: 'claude', progress: 1, handoff: 1 })
    const card = post({
      author: 'spec',
      via: 'claude',
      progress: 0,
      decision: '[{"label":"a"},{"label":"b"}]',
    })
    // An author the board never saw sign in counts as an agent, as the hand-off check reads it.
    const unknown = post({ author: 'codex', progress: 1 })
    // A post's files are kept: a rebuild of the table would cascade into them.
    sqlite
      .prepare(
        "INSERT INTO attachments (update_id, name, mime, size, stored_as, uploaded_by) VALUES (?, 'a.png', 'image/png', 1, 'x', 'claude')",
      )
      .run(progress)
    const before = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const tab = (id: number) =>
      (sqlite.prepare('SELECT tab FROM updates WHERE id = ?').get(id) as { tab: string }).tab
    expect({
      progress: tab(progress),
      persona: tab(persona),
      question: tab(question),
      human: tab(human),
      humanNote: tab(humanNote),
      agentNote: tab(agentNote),
      card: tab(card),
      unknown: tab(unknown),
    }).toEqual({
      progress: 'agents',
      persona: 'agents',
      question: 'main',
      human: 'main',
      humanNote: 'agents',
      agentNote: 'agents',
      card: 'main',
      unknown: 'agents',
    })
    // Every other column reads as it did (later migrations add the archive and repo request ones); no post
    // is a summary.
    const after = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )
    expect(
      after.map(
        ({ tab: _t, summary: _s, summary_change: _c, archive_tickets: _a, repo_request: _r, ...rest }) =>
          withoutDropped(rest),
      ),
    ).toEqual(before.map(withoutDropped))
    expect(after.every((u) => u.summary === 0 && u.summary_change === '')).toBe(true)
    expect(sqlite.prepare('SELECT update_id FROM attachments').all()).toEqual([{ update_id: progress }])
    expect(() => sqlite.prepare("UPDATE updates SET tab = 'other' WHERE id = ?").run(progress)).toThrow(
      /CHECK constraint/,
    )
    sqlite.close()
  })
})

describe('0031_project_tag_suggestions', () => {
  it('gives every project the default suggestions and keeps its rows and theirs', () => {
    const sqlite = databaseAt('0030_post_tabs_and_summary')
    const project = Number(
      sqlite
        .prepare('INSERT INTO projects (name, instructions, default_phases) VALUES (?, ?, ?)')
        .run('tags', 'Run the tests.', JSON.stringify(['Build'])).lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by, tags) VALUES (?, ?, ?, ?)')
        .run(project, 'Fix the form', 'claude', JSON.stringify(['Forms'])).lastInsertRowid,
    )
    sqlite.prepare('INSERT INTO tasks (ticket_id, text) VALUES (?, ?)').run(ticket, 'Repro it')
    sqlite
      .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
      .run(ticket, 'claude', 'Started.')
    const counts = () =>
      ['projects', 'stages', 'tickets', 'tasks', 'updates'].map(
        (table) => (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n,
      )
    const before = counts()

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(counts()).toEqual(before)
    expect(
      sqlite
        .prepare('SELECT name, instructions, default_phases, tag_suggestions FROM projects WHERE id = ?')
        .get(project),
    ).toEqual({
      name: 'tags',
      instructions: 'Run the tests.',
      default_phases: JSON.stringify(['Build']),
      tag_suggestions: JSON.stringify(['Bug', 'UI', 'Implementation', 'Report']),
    })
    expect(sqlite.prepare('SELECT tags FROM tickets WHERE id = ?').get(ticket)).toEqual({
      tags: JSON.stringify(['Forms']),
    })
    sqlite.close()
  })
})

describe('0033_archive_requests', () => {
  it('adds the archive request column without rebuilding the posts, so they and their files stay', () => {
    const sqlite = databaseAt('0032_passkey_sign_in')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('archive').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'Shipped', 'claude').lastInsertRowid,
    )
    const card = Number(
      sqlite
        .prepare('INSERT INTO updates (ticket_id, author, body, decision) VALUES (?, ?, ?, ?)')
        .run(ticket, 'claude', 'Which one?', JSON.stringify([{ label: 'A' }, { label: 'B' }]))
        .lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO attachments (update_id, name, mime, size, stored_as, uploaded_by) VALUES (?, 'a.png', 'image/png', 1, 'x', 'claude')",
      )
      .run(card)
    const before = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const after = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )
    // A later migration adds the repo request column.
    expect(after.map(({ archive_tickets: _a, repo_request: _r, ...rest }) => withoutDropped(rest))).toEqual(
      before.map(withoutDropped),
    )
    expect(after.map((u) => u.archive_tickets)).toEqual([null])
    expect(sqlite.prepare('SELECT update_id FROM attachments').all()).toEqual([{ update_id: card }])
    sqlite.close()
  })
})

describe('0034_work_timeline', () => {
  it('adds the stall threshold without rebuilding projects, and the events table with its checks', () => {
    const sqlite = databaseAt('0033_archive_requests')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('timeline').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'Kept', 'claude').lastInsertRowid,
    )

    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('0034_work_timeline') })

    expect(sqlite.prepare('SELECT stall_minutes FROM projects').all()).toEqual([{ stall_minutes: 30 }])
    expect(sqlite.prepare('SELECT id FROM tickets').all()).toEqual([{ id: ticket }])
    const fresh = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('new').lastInsertRowid)
    expect(sqlite.prepare('SELECT stall_minutes FROM projects WHERE id = ?').get(fresh)).toEqual({
      stall_minutes: 30,
    })
    expect(() => sqlite.prepare('UPDATE projects SET stall_minutes = 0').run()).toThrow(/CHECK/)
    expect(() => sqlite.prepare('UPDATE projects SET stall_minutes = 1441').run()).toThrow(/CHECK/)

    expect(columns(sqlite, 'ticket_events')).toEqual(
      expect.arrayContaining(['ticket_id', 'project_id', 'kind', 'agent', 'by', 'ref_id', 'reason', 'at']),
    )
    const insert = sqlite.prepare(
      'INSERT INTO ticket_events (ticket_id, project_id, kind, agent, by, reason) VALUES (?, ?, ?, ?, ?, ?)',
    )
    insert.run(ticket, project, 'wait_start', 'claude', 'claude', 'lock')
    expect(() => insert.run(ticket, project, 'nap', 'claude', 'claude', '')).toThrow(/CHECK/)
    expect(() => insert.run(ticket, project, 'wait_start', 'claude', 'claude', 'coffee')).toThrow(/CHECK/)
    const indexes = (sqlite.prepare("PRAGMA index_list('ticket_events')").all() as { name: string }[]).map(
      (i) => i.name,
    )
    expect(indexes).toEqual(expect.arrayContaining(['ticket_events_ticket_at', 'ticket_events_project_at']))
    // Deleting the ticket takes its events.
    sqlite.prepare('DELETE FROM tickets WHERE id = ?').run(ticket)
    expect(sqlite.prepare('SELECT count(*) AS n FROM ticket_events').get()).toEqual({ n: 0 })
    sqlite.close()
  })
})

describe('0035_auto_phase_state', () => {
  it('leaves existing tickets to be looked at for Merged, and no PR green by a local run, rows kept', () => {
    const sqlite = databaseAt('0034_work_timeline')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'Seeded before Merged', 'claude').lastInsertRowid,
    )
    sqlite.prepare('INSERT INTO tasks (ticket_id, text, position) VALUES (?, ?, ?)').run(ticket, 'Pushed', 0)
    sqlite
      .prepare(
        `INSERT INTO prs (project_id, number, title, url, author, head_ref, base_ref, head_sha, updated_at, fetched_at)
         VALUES (?, 7, 't', 'u', 'a', 'feat', 'main', 'abc', '2026-10-01', '2026-10-01')`,
      )
      .run(project)
    const before = {
      tickets: sqlite.prepare('SELECT * FROM tickets').all() as Record<string, unknown>[],
      tasks: sqlite
        .prepare('SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks')
        .all(),
      prs: sqlite.prepare('SELECT * FROM prs').all() as Record<string, unknown>[],
    }

    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('0035_auto_phase_state') })

    const tickets = sqlite.prepare('SELECT * FROM tickets').all() as Record<string, unknown>[]
    const prs = sqlite.prepare('SELECT * FROM prs').all() as Record<string, unknown>[]
    expect(tickets.map((t) => t.merged_phase_checked)).toEqual([0])
    expect(prs.map((p) => p.local_ci_sha)).toEqual([null])
    expect(tickets.map(({ merged_phase_checked: _m, ...rest }) => rest)).toEqual(before.tickets)
    expect(prs.map(({ local_ci_sha: _l, ...rest }) => rest)).toEqual(before.prs)
    expect(
      sqlite
        .prepare('SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks')
        .all(),
    ).toEqual(before.tasks)
    sqlite.close()
  })
})

describe('0036_pr_left_as', () => {
  it('leaves every stored PR without an answer from GitHub, rows kept', () => {
    const sqlite = databaseAt('0035_auto_phase_state')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const pr = sqlite.prepare(
      `INSERT INTO prs (project_id, number, title, url, author, head_ref, base_ref, head_sha, updated_at, fetched_at, open, merged_at, closed_at)
       VALUES (?, ?, 't', 'u', 'a', 'feat', 'main', 'abc', '2026-10-01', '2026-10-01', ?, ?, ?)`,
    )
    pr.run(project, 7, 1, null, null)
    pr.run(project, 8, 0, '2026-10-02', '2026-10-02')
    // Closed by an older refresh with no merge time: the case GitHub was never asked about.
    pr.run(project, 9, 0, null, '2026-10-03')
    const before = sqlite.prepare('SELECT * FROM prs').all()

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const prs = sqlite.prepare('SELECT * FROM prs').all() as Record<string, unknown>[]
    expect(prs.map((p) => p.left_as)).toEqual([null, null, null])
    // Every PR that existed involved me: the queue held only what the searches found.
    expect(prs.map((p) => p.involves_me)).toEqual(prs.map(() => 1))
    // Later migrations add the review request and involves-me columns.
    expect(prs.map(({ left_as: _l, requested: _r, involves_me: _i, ...rest }) => rest)).toEqual(before)
    sqlite.close()
  })
})

describe('0037_drop_handoff_post_phase', () => {
  // The migrator runs with foreign keys on; the migration must not need their cascade either.
  it.each([true, false])(
    'drops the top-level Hand-off post phase with its steps, and from stored lists (foreign keys %s)',
    (foreignKeys) => {
      const sqlite = databaseAt('0036_pr_left_as')
      sqlite.pragma(`foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`)
      const project = (phases: string | null) =>
        Number(
          sqlite.prepare('INSERT INTO projects (name, default_phases) VALUES (?, ?)').run('p', phases)
            .lastInsertRowid,
        )
      const builtIn = project(null)
      const custom = project('["Implementation","Pushed","PR","CI","Preview","Merged","Hand-off post"]')
      const without = project('["A","B"]')
      const onlyPost = project('["Hand-off post"]')
      const middle = project('[" hand-off POST ","Implementation","Hand-off post notes","Merged"]')

      const ticket = (
        title: string,
        extra: { status?: string; archivedAt?: string; parentId?: number } = {},
      ) =>
        Number(
          sqlite
            .prepare(
              'INSERT INTO tickets (project_id, title, created_by, status, archived_at, parent_id) VALUES (?, ?, ?, ?, ?, ?)',
            )
            .run(
              builtIn,
              title,
              'claude',
              extra.status ?? 'todo',
              extra.archivedAt ?? null,
              extra.parentId ?? null,
            ).lastInsertRowid,
        )
      const task = (
        ticketId: number,
        text: string,
        position: number,
        done = false,
        parentId?: number,
        blocked = false,
      ) =>
        Number(
          sqlite
            .prepare(
              'INSERT INTO tasks (ticket_id, text, position, done, parent_id, blocked, blocked_reason) VALUES (?, ?, ?, ?, ?, ?, ?)',
            )
            .run(
              ticketId,
              text,
              position,
              done ? 1 : 0,
              parentId ?? null,
              blocked ? 1 : 0,
              blocked ? 'a key' : '',
            ).lastInsertRowid,
        )

      // At 100% with its Hand-off post done.
      const full = ticket('Full')
      const fullImpl = task(full, 'Implementation', 0, true)
      task(full, 'Write it', 0, true, fullImpl)
      task(full, 'Hand-off post', 1, true)
      // Its only open task was Hand-off post.
      const almost = ticket('Almost')
      task(almost, 'Implementation', 0, true)
      task(almost, 'Hand-off post', 1)
      // 3 of 4 phases done, Hand-off post (done) in the middle.
      const most = ticket('Most')
      const mostImpl = task(most, 'Implementation', 0, true)
      task(most, 'Hand-off post', 1, true)
      task(most, 'Pushed', 2, true)
      task(most, 'PR', 3)
      // A step of that name under another phase is someone's choice; so are other spellings.
      const kept = [
        task(most, 'Hand-off post', 0, false, mostImpl, true),
        task(most, 'Handoff post', 4),
        task(most, 'Hand-off post notes', 5, true),
      ]
      // Archived, odd spacing and case, with steps under it.
      const archived = ticket('Archived', { status: 'done', archivedAt: '2026-10-01' })
      task(archived, 'Implementation', 0, true)
      const archivedPost = task(archived, ' hand-off POST ', 1)
      task(archived, 'Summary', 0, true, archivedPost)
      task(archived, 'Screenshots', 1, false, archivedPost)
      // Closed with Hand-off post as its only task.
      const closed = ticket('Closed', { status: 'done' })
      task(closed, 'Hand-off post', 0, true)
      // A lane of the full ticket.
      const lane = ticket('Lane', { parentId: full })
      task(lane, 'Implementation', 0)
      task(lane, 'Hand-off post', 1, true)

      const rows = (where: string, ...params: unknown[]) =>
        sqlite
          .prepare(
            `SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks WHERE ${where} ORDER BY id`,
          )
          .all(...params)
      const progress = (where: string, ...params: unknown[]) =>
        sqlite
          .prepare(`SELECT coalesce(sum(done), 0) AS done, count(*) AS total FROM tasks WHERE ${where}`)
          .get(...params)
      const rollup = `ticket_id IN (SELECT id FROM tickets WHERE id = ? OR parent_id = ?)`
      const before = {
        kept: rows(`id IN (${kept.join(', ')})`),
        // Everything but the top-level Hand-off posts and the archived one's steps.
        others: rows(
          "(parent_id IS NOT NULL OR lower(trim(text)) <> 'hand-off post') AND parent_id IS NOT ?",
          archivedPost,
        ),
        tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
        stored: sqlite.prepare('SELECT id, default_phases FROM projects WHERE id = ?').get(without),
      }
      expect(before.kept).toHaveLength(3)
      expect(progress('ticket_id = ?', most)).toEqual({ done: 4, total: 7 })
      expect(progress(rollup, full, full)).toEqual({ done: 4, total: 5 })

      // Up to this migration only: a later one (0042_summary_phase) adds a phase to these tickets.
      migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('0037_drop_handoff_post_phase') })

      expect(rows("parent_id IS NULL AND lower(trim(text)) = 'hand-off post'")).toEqual([])
      expect(rows('parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM tasks)')).toEqual([])
      // Every other row is as it was: done, blocked, position and parent included.
      expect(rows(`id IN (${kept.join(', ')})`)).toEqual(before.kept)
      expect(rows('1')).toEqual(before.others)
      expect(
        ticketsAsTheyWere(
          sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
        ),
      ).toEqual(before.tickets)

      expect(progress('ticket_id = ?', full)).toEqual({ done: 2, total: 2 })
      expect(progress('ticket_id = ?', almost)).toEqual({ done: 1, total: 1 })
      // Its phases alone: 3 of 4 before, 2 of 3 now.
      expect(
        progress('ticket_id = ? AND parent_id IS NULL AND id NOT IN (?, ?)', most, ...kept.slice(1)),
      ).toEqual({
        done: 2,
        total: 3,
      })
      expect(progress('ticket_id = ?', most)).toEqual({ done: 3, total: 6 })
      expect(progress('ticket_id = ?', archived)).toEqual({ done: 1, total: 1 })
      expect(progress('ticket_id = ?', closed)).toEqual({ done: 0, total: 0 })
      expect(progress('ticket_id = ?', lane)).toEqual({ done: 0, total: 1 })
      // The full ticket's rollup with its lane.
      expect(progress(rollup, full, full)).toEqual({ done: 2, total: 3 })
      // The phases left keep their positions, gap included.
      expect(
        sqlite
          .prepare(
            'SELECT text, position FROM tasks WHERE ticket_id = ? AND parent_id IS NULL ORDER BY position, id',
          )
          .all(most),
      ).toEqual([
        { text: 'Implementation', position: 0 },
        { text: 'Pushed', position: 2 },
        { text: 'PR', position: 3 },
        { text: 'Handoff post', position: 4 },
        { text: 'Hand-off post notes', position: 5 },
      ])

      const phases = (id: number) =>
        (
          sqlite.prepare('SELECT default_phases FROM projects WHERE id = ?').get(id) as {
            default_phases: string | null
          }
        ).default_phases
      expect(phases(builtIn)).toBeNull()
      expect(JSON.parse(phases(custom)!)).toEqual([
        'Implementation',
        'Pushed',
        'PR',
        'CI',
        'Preview',
        'Merged',
      ])
      expect(sqlite.prepare('SELECT id, default_phases FROM projects WHERE id = ?').get(without)).toEqual(
        before.stored,
      )
      expect(JSON.parse(phases(onlyPost)!)).toEqual([])
      expect(JSON.parse(phases(middle)!)).toEqual(['Implementation', 'Hand-off post notes', 'Merged'])
      sqlite.close()
    },
  )
})

describe('0038_multi_repo_tickets_and_runs', () => {
  it("gives every ticket its repo as a one-repo list, and every workspace its ticket's repo, changing nothing else", () => {
    const sqlite = databaseAt('0037_drop_handoff_post_phase')
    const insertProject = sqlite.prepare('INSERT INTO projects (name) VALUES (?)')
    const project = (name: string) => Number(insertProject.run(name).lastInsertRowid)
    const two = project('two repos')
    const none = project('no repos')
    const repo = (projectId: number, name: string) =>
      Number(
        sqlite
          .prepare('INSERT INTO repos (project_id, name, repo_path) VALUES (?, ?, ?)')
          .run(projectId, name, `/code/${name}`).lastInsertRowid,
      )
    // Inserted out of name order: the project's first repo is the lowest name, as the board lists them.
    const web = repo(two, 'web')
    const api = repo(two, 'api')
    const ticket = sqlite.prepare(
      'INSERT INTO tickets (project_id, repo_id, parent_id, title, created_by, branch, base_branch, pr_number) VALUES (@project, @repo, @parent, @title, @by, @branch, @base, @pr)',
    )
    const add = (title: string, over: Record<string, unknown> = {}) =>
      Number(
        ticket.run({
          project: two,
          repo: null,
          parent: null,
          title,
          by: 'claude',
          branch: '',
          base: 'main',
          pr: null,
          ...over,
        }).lastInsertRowid,
      )
    const onWeb = add('on web', { repo: web, branch: 'feat/web', base: 'dev', pr: 12 })
    const firstRepo = add('no repo given', { branch: 'feat/first' })
    const lane = add('a lane', { repo: web, parent: onWeb, branch: 'lane/web', base: 'feat/web' })
    const repoless = add('nowhere', { project: none, branch: 'feat/x' })
    sqlite.prepare('INSERT INTO tasks (ticket_id, text) VALUES (?, ?)').run(onWeb, 'Implementation')
    sqlite
      .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
      .run(onWeb, 'claude', 'Started.')
    const workspace = sqlite.prepare('INSERT INTO workspaces (ticket_id, name, path) VALUES (?, ?, ?)')
    const wsWeb = Number(workspace.run(onWeb, 'wt', '/code/web-feat').lastInsertRowid)
    const wsFirst = Number(workspace.run(firstRepo, 'wt', '/code/api-feat').lastInsertRowid)
    const wsNone = Number(workspace.run(repoless, 'wt', '').lastInsertRowid)

    const counts = () =>
      ['projects', 'repos', 'tickets', 'tasks', 'updates', 'workspaces'].map(
        (table) => (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n,
      )
    const before = counts()
    const tickets = () =>
      sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[]
    const ticketsBefore = tickets()

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(counts()).toEqual(before)
    // The tickets themselves are untouched, their repo, branch and PR included (a later migration adds
    // their place in the column).
    expect(ticketsAsTheyWere(tickets()).map(({ rank: _r, ...rest }) => withoutDropped(rest))).toEqual(
      ticketsBefore.map(withoutDropped),
    )
    expect(
      sqlite
        .prepare(
          'SELECT ticket_id, repo_id, branch, base_branch, pr_number, position FROM ticket_repos ORDER BY ticket_id',
        )
        .all(),
    ).toEqual([
      { ticket_id: onWeb, repo_id: web, branch: 'feat/web', base_branch: 'dev', pr_number: 12, position: 0 },
      {
        ticket_id: firstRepo,
        repo_id: api,
        branch: 'feat/first',
        base_branch: 'main',
        pr_number: null,
        position: 0,
      },
      {
        ticket_id: lane,
        repo_id: web,
        branch: 'lane/web',
        base_branch: 'feat/web',
        pr_number: null,
        position: 0,
      },
    ])
    expect(sqlite.prepare('SELECT id, repo_id FROM workspaces ORDER BY id').all()).toEqual([
      { id: wsWeb, repo_id: web },
      { id: wsFirst, repo_id: api },
      { id: wsNone, repo_id: null },
    ])
    expect(sqlite.prepare('SELECT runs_seeded FROM repos').all()).toEqual([
      { runs_seeded: 0 },
      { runs_seeded: 0 },
    ])
    expect(sqlite.prepare('SELECT count(*) AS n FROM run_configs').get()).toEqual({ n: 0 })

    // A repo deleted takes its ticket rows and run configs with it, and leaves its workspaces on the primary.
    sqlite
      .prepare("INSERT INTO run_configs (repo_id, name, type, start) VALUES (?, 'Preview', 'preview', 'x')")
      .run(web)
    sqlite.prepare('DELETE FROM repos WHERE id = ?').run(web)
    expect(sqlite.prepare('SELECT count(*) AS n FROM run_configs').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT ticket_id FROM ticket_repos ORDER BY ticket_id').all()).toEqual([
      { ticket_id: firstRepo },
    ])
    expect(sqlite.prepare('SELECT repo_id FROM workspaces WHERE id = ?').get(wsWeb)).toEqual({
      repo_id: null,
    })
    expect(() =>
      sqlite.prepare("INSERT INTO run_configs (repo_id, name, type) VALUES (?, 'x', 'cron')").run(api),
    ).toThrow(/CHECK constraint/)
    sqlite.close()
  })
})

describe('0041_repo_requests', () => {
  it('adds the repo request column without rebuilding the posts, so they, their cards and files stay', () => {
    const sqlite = databaseAt('0040_project_layout')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('repos').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'New repo', 'claude').lastInsertRowid,
    )
    const card = Number(
      sqlite
        .prepare(
          'INSERT INTO updates (ticket_id, author, body, decision, archive_tickets) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          ticket,
          'claude',
          'Archive #1?',
          JSON.stringify([{ label: 'Archive' }, { label: 'Keep' }]),
          JSON.stringify([ticket]),
        ).lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO attachments (update_id, name, mime, size, stored_as, uploaded_by) VALUES (?, 'a.png', 'image/png', 1, 'x', 'claude')",
      )
      .run(card)
    const before = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const after = updatesWithDelivered(
      sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
    )
    expect(after.map(({ repo_request: _r, ...rest }) => withoutDropped(rest))).toEqual(
      before.map(withoutDropped),
    )
    expect(after.map((u) => u.repo_request)).toEqual([null])
    expect(sqlite.prepare('SELECT update_id FROM attachments').all()).toEqual([{ update_id: card }])
    sqlite.close()
  })
})

describe('0042_summary_phase', () => {
  it('adds Summary to open tickets with the hand-off phases, before Merged, and to lists equal to the built-in one', () => {
    const sqlite = databaseAt('0041_repo_requests')
    const project = (phases: string | null) =>
      Number(
        sqlite.prepare('INSERT INTO projects (name, default_phases) VALUES (?, ?)').run('p', phases)
          .lastInsertRowid,
      )
    const builtIn = project(null)
    const oldList = project('["Implementation","Pushed","PR","CI","Preview","Merged"]')
    const spaced = project('[" implementation ","PUSHED","pr","Ci","preview\\n","merged"]')
    const removed = project('["Implementation","Pushed","PR","Merged"]')
    const renamed = project('["Implementation","Pushed","PR","CI","Demo","Merged"]')
    const reordered = project('["Implementation","PR","Pushed","CI","Preview","Merged"]')
    const added = project('["Implementation","Pushed","PR","CI","Preview","Merged","Docs"]')
    const none = project('[]')
    const stage = sqlite.prepare('INSERT INTO stages (project_id, key, name, kind) VALUES (?, ?, ?, ?)')
    for (const [key, kind] of [
      ['todo', 'open'],
      ['in_progress', 'active'],
      ['review', 'review'],
      ['done', 'done'],
      ['cancelled', 'cancelled'],
      ['shipped', 'done'],
    ])
      stage.run(builtIn, key, key, kind)

    const ticket = (
      title: string,
      extra: { status?: string; archivedAt?: string; parentId?: number; prId?: number } = {},
    ) =>
      Number(
        sqlite
          .prepare(
            'INSERT INTO tickets (project_id, title, created_by, status, archived_at, parent_id, pr_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            builtIn,
            title,
            'claude',
            extra.status ?? 'in_progress',
            extra.archivedAt ?? null,
            extra.parentId ?? null,
            extra.prId ?? null,
          ).lastInsertRowid,
      )
    const task = (ticketId: number, text: string, position: number, done = false, parentId?: number) =>
      Number(
        sqlite
          .prepare('INSERT INTO tasks (ticket_id, text, position, done, parent_id) VALUES (?, ?, ?, ?, ?)')
          .run(ticketId, text, position, done ? 1 : 0, parentId ?? null).lastInsertRowid,
      )
    /** Seeded as addTasks does: the steps take positions after their phase, the phases after them. */
    const phased = (ticketId: number, phases: string[], doneUpTo = 0) => {
      let position = 0
      for (const [i, text] of phases.entries()) {
        const id = task(ticketId, text, position++, i < doneUpTo)
        if (text === 'Implementation') task(ticketId, 'step', position++, i < doneUpTo, id)
      }
    }
    const BUILT_IN_OLD = ['Implementation', 'Pushed', 'PR', 'CI', 'Preview', 'Merged']

    const open = ticket('Open')
    phased(open, BUILT_IN_OLD, 3)
    const inReview = ticket('In review', { status: 'review' })
    phased(inReview, BUILT_IN_OLD, 5)
    const noMerged = ticket('No Merged')
    phased(noMerged, ['Implementation', 'Pushed', 'PR'])
    // Merged sharing its position with an earlier phase (older rows): Summary still lands between them.
    const shared = ticket('Shared positions')
    task(shared, 'Implementation', 0)
    task(shared, 'Preview', 1)
    task(shared, ' MERGED ', 1)
    task(shared, 'Notes', 2)
    // Not touched: these.
    const hasSummary = ticket('Has Summary')
    phased(hasSummary, ['Implementation', 'Pushed', ' summary ', 'Merged'])
    // A step named Summary is an ordinary task: the ticket still gets the phase.
    const subSummary = ticket('Summary as a step only')
    const subImpl = task(subSummary, 'Implementation', 0)
    task(subSummary, 'Summary', 1, false, subImpl)
    task(subSummary, 'Merged', 2)
    const done = ticket('Done', { status: 'done' })
    phased(done, BUILT_IN_OLD, 6)
    const shipped = ticket('Shipped', { status: 'shipped' })
    phased(shipped, BUILT_IN_OLD, 6)
    const cancelled = ticket('Cancelled', { status: 'cancelled' })
    phased(cancelled, BUILT_IN_OLD)
    const archived = ticket('Archived', { archivedAt: '2026-10-01' })
    phased(archived, BUILT_IN_OLD)
    // A PR's own ticket, from the queue.
    const repo = Number(
      sqlite
        .prepare("INSERT INTO repos (project_id, name, repo_path) VALUES (?, 'r', '/code/r')")
        .run(builtIn).lastInsertRowid,
    )
    const prRow = Number(
      sqlite
        .prepare(
          "INSERT INTO prs (project_id, repo_id, number, title, url, author, head_ref, base_ref, head_sha, updated_at, fetched_at) VALUES (?, ?, 7, 't', 'u', 'a', 'h', 'main', 's', 'x', 'x')",
        )
        .run(builtIn, repo).lastInsertRowid,
    )
    const prTicket = ticket('A PR', { prId: prRow })
    phased(prTicket, BUILT_IN_OLD)
    const lane = ticket('Lane without phases', { parentId: open })
    task(lane, 'Implementation', 0)
    task(lane, 'Write it', 1)
    const plain = ticket('No tasks')

    const tasks = () =>
      sqlite
        .prepare(
          'SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks ORDER BY id',
        )
        .all() as Record<string, unknown>[]
    const before = {
      tasks: tasks(),
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
      lists: sqlite.prepare('SELECT id, default_phases FROM projects ORDER BY id').all(),
    }

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const order = (ticketId: number) =>
      (
        sqlite
          .prepare('SELECT text FROM tasks WHERE ticket_id = ? AND parent_id IS NULL ORDER BY position, id')
          .all(ticketId) as { text: string }[]
      ).map((r) => r.text)
    const phases = ['Implementation', 'Pushed', 'PR', 'CI', 'Preview', 'Summary', 'Merged']
    const tree = (ticketId: number) =>
      (
        sqlite
          .prepare('SELECT text, parent_id FROM tasks WHERE ticket_id = ? ORDER BY position, id')
          .all(ticketId) as { text: string; parent_id: number | null }[]
      ).map((r) => (r.parent_id ? `- ${r.text}` : r.text))
    expect(order(open)).toEqual(phases)
    expect(order(inReview)).toEqual(phases)
    expect(order(noMerged)).toEqual(['Implementation', 'Pushed', 'PR', 'Summary'])
    expect(order(shared)).toEqual(['Implementation', 'Preview', 'Summary', ' MERGED ', 'Notes'])
    expect(tree(subSummary)).toEqual(['Implementation', '- Summary', 'Summary', 'Merged'])
    // A step keeps its place under its phase, in the tree as the page reads it.
    expect(tree(open)).toEqual([
      'Implementation',
      '- step',
      'Pushed',
      'PR',
      'CI',
      'Preview',
      'Summary',
      'Merged',
    ])
    // Added unticked, never blocked, once.
    const summaries = sqlite
      .prepare(
        "SELECT ticket_id, done, blocked, blocked_reason FROM tasks WHERE text = 'Summary' AND parent_id IS NULL ORDER BY ticket_id",
      )
      .all()
    expect(summaries).toEqual(
      [open, inReview, noMerged, shared, subSummary].map((ticket_id) => ({
        ticket_id,
        done: 0,
        blocked: 0,
        blocked_reason: '',
      })),
    )
    // Every row that was there is there, as it was but for the positions that made room.
    const after = tasks()
    const moved = new Set([open, inReview, shared, subSummary])
    expect(after.slice(0, before.tasks.length).map(({ position: _p, ...rest }) => rest)).toEqual(
      before.tasks.map(({ position: _p, ...rest }) => rest),
    )
    expect(
      after
        .slice(0, before.tasks.length)
        .filter((t) => !moved.has(t.ticket_id as number))
        .map((t) => t.position),
    ).toEqual(before.tasks.filter((t) => !moved.has(t.ticket_id as number)).map((t) => t.position))
    expect(after).toHaveLength(before.tasks.length + 5)
    for (const id of [hasSummary, done, shipped, cancelled, archived, prTicket, lane, plain])
      expect(after.filter((t) => t.ticket_id === id)).toEqual(before.tasks.filter((t) => t.ticket_id === id))
    // A later migration adds the tickets' place in the column: the rest of each is what it was.
    expect(
      ticketsAsTheyWere(
        sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
      ).map(({ rank: _r, ...rest }) => withoutDropped(rest)),
    ).toEqual(before.tickets.map(withoutDropped))

    const list = (id: number) =>
      (
        sqlite.prepare('SELECT default_phases FROM projects WHERE id = ?').get(id) as {
          default_phases: string | null
        }
      ).default_phases
    expect(list(builtIn)).toBeNull()
    expect(JSON.parse(list(oldList)!)).toEqual(phases)
    expect(JSON.parse(list(spaced)!)).toEqual([
      ' implementation ',
      'PUSHED',
      'pr',
      'Ci',
      'preview\n',
      'Summary',
      'merged',
    ])
    const lists = new Map(
      (before.lists as { id: number; default_phases: string | null }[]).map((r) => [r.id, r.default_phases]),
    )
    for (const id of [removed, renamed, reordered, added, none]) expect(list(id)).toBe(lists.get(id))
    sqlite.close()
  })
})

describe('0046_drop_resume_note', () => {
  it('drops the resume columns and the handoff marker, keeping every ticket, task and post', () => {
    const sqlite = databaseAt('0045_work_event_on')
    const project = Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('p').lastInsertRowid)
    const ticket = Number(
      sqlite
        .prepare(
          'INSERT INTO tickets (project_id, title, created_by, resume_note, resume_at, resume_by, resume_sha) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          project,
          'Carried over',
          'enrique',
          '**State:** halfway',
          '2026-11-01T12:00:00.000Z',
          'claude',
          '0123456789abcdef',
        ).lastInsertRowid,
    )
    sqlite.prepare('INSERT INTO tasks (ticket_id, text, position) VALUES (?, ?, ?)').run(ticket, 'step', 0)
    const post = Number(
      sqlite
        .prepare('INSERT INTO updates (ticket_id, author, body, handoff) VALUES (?, ?, ?, ?)')
        .run(ticket, 'claude', 'where it stands', 1).lastInsertRowid,
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'tickets')).not.toContain('resume_note')
    expect(columns(sqlite, 'tickets')).not.toContain('resume_at')
    expect(columns(sqlite, 'tickets')).not.toContain('resume_by')
    expect(columns(sqlite, 'tickets')).not.toContain('resume_sha')
    expect(columns(sqlite, 'updates')).not.toContain('handoff')
    expect(sqlite.prepare('SELECT id, title FROM tickets WHERE id = ?').get(ticket)).toEqual({
      id: ticket,
      title: 'Carried over',
    })
    expect(sqlite.prepare('SELECT ticket_id, text FROM tasks WHERE ticket_id = ?').get(ticket)).toEqual({
      ticket_id: ticket,
      text: 'step',
    })
    expect(
      sqlite.prepare('SELECT id, ticket_id, author, body, progress FROM updates WHERE id = ?').get(post),
    ).toEqual({ id: post, ticket_id: ticket, author: 'claude', body: 'where it stands', progress: 1 })
    sqlite.close()
  })
})

describe('0053_approved_stage', () => {
  it('adds Approved right after In review, moving the stages below it down and keeping the others as they were', () => {
    const sqlite = databaseAt('0052_project_notes')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const stage = sqlite.prepare(
      'INSERT INTO stages (project_id, key, name, kind, color, position) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const defaults = [
      ['backlog', 'Backlog', 'open', 'slate'],
      ['todo', 'To do', 'open', 'gray'],
      ['in_progress', 'In progress', 'active', 'sky'],
      ['blocked', 'Blocked', 'blocked', 'amber'],
      ['review', 'In review', 'review', 'violet'],
      ['done', 'Done', 'done', 'emerald'],
      ['cancelled', 'Cancelled', 'cancelled', 'slate'],
    ]
    const seed = (pid: number, stages: string[][], start = 0) =>
      stages.forEach((s, i) => stage.run(pid, ...s, start + i))
    const a = project('defaults')
    seed(a, defaults)
    // A stage of its own after In review: it stays, one place further down.
    const b = project('custom')
    seed(b, [...defaults.slice(0, 5), ['release', 'Release', 'done', 'gray'], ...defaults.slice(5)])
    // A project that never had In review: its own layout is left alone.
    const c = project('no review')
    seed(c, [
      ['todo', 'To do', 'open', 'gray'],
      ['doing', 'Doing', 'active', 'sky'],
      ['done', 'Done', 'done', 'emerald'],
    ])
    // A project that already has an Approved stage: nothing is added.
    const d = project('already')
    seed(d, [...defaults.slice(0, 5), ['approved', 'Approved', 'review', 'teal'], ...defaults.slice(5)])
    // Tickets keep their stage.
    const ticket = sqlite.prepare(
      'INSERT INTO tickets (project_id, title, created_by, status) VALUES (?, ?, ?, ?)',
    )
    const shipped = Number(ticket.run(a, 'Shipped', 'claude', 'done').lastInsertRowid)
    const waiting = Number(ticket.run(b, 'Waiting', 'claude', 'review').lastInsertRowid)

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const stages = (pid: number) =>
      sqlite
        .prepare(
          'SELECT key, name, kind, color, position FROM stages WHERE project_id = ? ORDER BY position, id',
        )
        .all(pid) as { key: string; position: number }[]
    expect(stages(a).map((s) => s.key)).toEqual([
      'backlog',
      'todo',
      'in_progress',
      'blocked',
      'review',
      'approved',
      'done',
      'cancelled',
    ])
    expect(stages(a).find((s) => s.key === 'approved')).toMatchObject({
      name: 'Approved',
      // 0053 made it a review stage; 0064 gives it a kind of its own.
      kind: 'approved',
      color: 'teal',
      position: 5,
    })
    expect(stages(b).map((s) => s.key)).toEqual([
      'backlog',
      'todo',
      'in_progress',
      'blocked',
      'review',
      'approved',
      'release',
      'done',
      'cancelled',
    ])
    // Nothing lands on the same place.
    for (const pid of [a, b, d])
      expect(new Set(stages(pid).map((s) => s.position)).size).toBe(stages(pid).length)
    // No In review: no Approved either; one already there is the one kept.
    expect(stages(c).map((s) => s.key)).toEqual(['todo', 'doing', 'done'])
    expect(stages(d).filter((s) => s.key === 'approved')).toHaveLength(1)
    expect(stages(d).find((s) => s.key === 'approved')!.position).toBe(5)

    const status = (id: number) =>
      (sqlite.prepare('SELECT status FROM tickets WHERE id = ?').get(id) as { status: string }).status
    expect(status(shipped)).toBe('done')
    expect(status(waiting)).toBe('review')
    sqlite.close()
  })
})

describe('0050_widen_ticket_complexity', () => {
  it('keeps every ticket at its level and every row that refers to it, and accepts max afterwards', () => {
    const sqlite = databaseAt('0049_annotated_attachments')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('levels').lastInsertRowid,
    )
    const repo = Number(
      sqlite
        .prepare("INSERT INTO repos (project_id, name, repo_path) VALUES (?, 'api', '/code/api')")
        .run(project).lastInsertRowid,
    )
    const insert = sqlite.prepare(
      `INSERT INTO tickets (project_id, repo_id, parent_id, title, created_by, status, complexity, rank)
       VALUES (@project, @repo, @parent, @title, 'claude', @status, @level, @rank)`,
    )
    const add = (title: string, level: string, extra: Record<string, unknown> = {}) =>
      Number(
        insert.run({
          project,
          repo: null,
          parent: null,
          title,
          status: 'todo',
          level,
          rank: null,
          ...extra,
        }).lastInsertRowid,
      )
    const low = add('low', 'low')
    const mid = add('mid', 'mid')
    const high = add('high', 'high', { status: 'review', rank: 2 })
    const lane = add('lane of high', 'high', { parent: high, repo })
    // Written without a level, as the board writes one it was not given.
    const plain = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, 'no level', 'claude')")
        .run(project).lastInsertRowid,
    )

    // The rows that refer to a ticket, a table rebuild's cascade would take with it.
    const impl = Number(
      sqlite
        .prepare('INSERT INTO tasks (ticket_id, text, position) VALUES (?, ?, ?)')
        .run(high, 'Implementation', 0).lastInsertRowid,
    )
    sqlite
      .prepare('INSERT INTO tasks (ticket_id, parent_id, text, position, done) VALUES (?, ?, ?, ?, ?)')
      .run(high, impl, 'Write it', 0, 1)
    const post = Number(
      sqlite
        .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
        .run(high, 'claude', 'Started.').lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO attachments (update_id, name, mime, size, stored_as, uploaded_by) VALUES (?, 'a.png', 'image/png', 1, 'x', 'claude')",
      )
      .run(post)
    sqlite
      .prepare(
        "INSERT INTO comments (parent_type, parent_id, author, body) VALUES ('ticket', ?, 'enrique', 'Go on')",
      )
      .run(high)
    const repos = sqlite.prepare(
      'INSERT INTO ticket_repos (ticket_id, repo_id, branch, base_branch, pr_number, position) VALUES (?, ?, ?, ?, ?, ?)',
    )
    repos.run(high, repo, 'feat/high', 'dev', 12, 0)
    repos.run(lane, repo, 'feat/lane', 'feat/high', null, 0)
    sqlite
      .prepare(
        "INSERT INTO workspaces (ticket_id, repo_id, name, path) VALUES (?, ?, 'wt', '/code/api-feat')",
      )
      .run(high, repo)
    sqlite
      .prepare('INSERT INTO ticket_events (ticket_id, project_id, kind, agent, "by") VALUES (?, ?, ?, ?, ?)')
      .run(high, project, 'heartbeat', 'claude', 'claude')
    sqlite.prepare('INSERT INTO ticket_needs (ticket_id, needs_id) VALUES (?, ?)').run(high, low)

    const rows = () => ({
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all(),
      tasks: sqlite
        .prepare(
          'SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks ORDER BY id',
        )
        .all(),
      updates: updatesWithDelivered(
        sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
      ),
      attachments: sqlite.prepare('SELECT * FROM attachments ORDER BY id').all(),
      comments: sqlite.prepare('SELECT * FROM comments ORDER BY id').all(),
      ticket_repos: sqlite.prepare('SELECT * FROM ticket_repos ORDER BY ticket_id, position').all(),
      workspaces: sqlite.prepare('SELECT * FROM workspaces ORDER BY id').all(),
      ticket_events: sqlite.prepare('SELECT * FROM ticket_events ORDER BY id').all(),
      ticket_needs: sqlite.prepare('SELECT * FROM ticket_needs ORDER BY ticket_id').all(),
    })
    const before = rows()
    expect(before.tickets).toHaveLength(5)

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    // Every ticket kept its id, its level and the rest of its columns, and so did each row that refers to one.
    const after = rows()
    // 0067 adds who moved a ticket and how to the stage events: '' on every event that existed.
    const events = withoutRunFacts(after.ticket_events).map((row) => {
      const { moved_by, how, ...rest } = row as Record<string, unknown>
      expect([moved_by, how]).toEqual(['', ''])
      return rest
    })
    expect({
      ...after,
      tickets: ticketsAsTheyWere(after.tickets as Record<string, unknown>[]),
      ticket_events: eventsAsTheyWere(events),
      ticket_needs: needsWithAutoColumns(after.ticket_needs as Record<string, unknown>[]),
    }).toEqual(before)
    expect(
      Object.fromEntries(
        (after.tickets as { id: number; complexity: string }[]).map((t) => [t.id, t.complexity]),
      ),
    ).toEqual({ [low]: 'low', [mid]: 'mid', [high]: 'high', [lane]: 'high', [plain]: 'mid' })

    // The widened check takes max, and still refuses anything outside the four, case included.
    for (const level of ['low', 'mid', 'high', 'max']) {
      sqlite.prepare('UPDATE tickets SET complexity = ? WHERE id = ?').run(level, mid)
      expect(sqlite.prepare('SELECT complexity FROM tickets WHERE id = ?').get(mid)).toEqual({
        complexity: level,
      })
    }
    const setLevel = sqlite.prepare('UPDATE tickets SET complexity = ? WHERE id = ?')
    for (const level of ['Max', 'maximum', 'extreme', ''])
      expect(() => setLevel.run(level, mid)).toThrow(/CHECK constraint/)
    expect(() =>
      sqlite
        .prepare(
          "INSERT INTO tickets (project_id, title, created_by, complexity) VALUES (?, 'x', 'claude', 'max')",
        )
        .run(project),
    ).not.toThrow()
    expect(sqlite.prepare('SELECT complexity FROM tickets ORDER BY id DESC LIMIT 1').get()).toEqual({
      complexity: 'max',
    })
    // Foreign keys are on again afterwards: the rebuilt table's rows are the parent its children point at.
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(() => sqlite.prepare("INSERT INTO tasks (ticket_id, text) VALUES (999999, 'x')").run()).toThrow(
      /FOREIGN KEY/,
    )
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    sqlite.close()
  })
})

describe('0051_agent_cards', () => {
  it('adds the agent cards table without touching the rows a board on 0050 already has', () => {
    const sqlite = databaseAt('0050_widen_ticket_complexity')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name, instructions) VALUES (?, ?)').run('cards', 'Tests.')
        .lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by, branch) VALUES (?, ?, ?, ?)')
        .run(project, 'Kept', 'claude', 'feat/kept').lastInsertRowid,
    )
    sqlite.prepare('INSERT INTO tasks (ticket_id, text, position) VALUES (?, ?, ?)').run(ticket, 'step', 0)
    sqlite
      .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
      .run(ticket, 'claude', 'Started.')
    const before = {
      projects: withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()),
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all(),
      tasks: sqlite
        .prepare(
          'SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks ORDER BY id',
        )
        .all(),
      updates: updatesWithDelivered(
        sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
      ),
    }

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    // The existing tables are exactly what they were. Projects gained columns later (0055 kinds, 0061 the
    // resume command, 0065 the workflow): every project that existed is software now, and every column 0050 had is unchanged.
    expect(before.projects.length).toBeGreaterThan(0)
    const projects = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    expect(projects.map((row) => row.kinds)).toEqual(before.projects.map(() => '["software"]'))
    // 0065 gave every project the Standard workflow and no tweaks.
    expect(projects.map((row) => [row.workflow_preset, row.workflow_tweaks])).toEqual(
      before.projects.map(() => ['standard', null]),
    )
    expect(
      projects.map((row) => {
        const {
          kinds: _kinds,
          resume_command: _command,
          resume_timeout_minutes: _timeout,
          workflow_preset: _preset,
          workflow_tweaks: _tweaks,
          workflow_custom: _custom,
          workflow_tags: _tags,
          resume_template: _rt,
          resume_template_by: _rb,
          resume_template_at: _ra,
          waiting_long_days: _waiting,
          ...kept
        } = row
        return kept
      }),
    ).toEqual(before.projects)
    expect(
      ticketsAsTheyWere(
        sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
      ),
    ).toEqual(before.tickets)
    expect(
      sqlite
        .prepare(
          'SELECT id, ticket_id, parent_id, text, done, position, blocked, blocked_reason FROM tasks ORDER BY id',
        )
        .all(),
    ).toEqual(before.tasks)
    expect(
      updatesWithDelivered(
        sqlite.prepare('SELECT * FROM updates ORDER BY id').all() as Record<string, unknown>[],
      ),
    ).toEqual(before.updates)

    expect(columns(sqlite, 'agent_cards')).toEqual([
      'id',
      'project_id',
      'kind',
      'actor',
      'title',
      'request',
      'body',
      'reason',
      'total',
      'done',
      'state',
      'step',
      'result',
      'href',
      'startedAt',
      'updatedAt',
      'finishedAt',
    ])

    const insert = sqlite.prepare(
      `INSERT INTO agent_cards (project_id, kind, actor, title, request, body, reason, total, done, state, step, result, href, startedAt, updatedAt, finishedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const tracked = Number(
      insert.run(
        project,
        'tracked',
        'claude',
        'The release build',
        'let me know when the release is built',
        '',
        '',
        4,
        1,
        'running',
        'bundling',
        null,
        `/projects/${project}`,
        '2026-11-01T09:00:00.000Z',
        '2026-11-01T09:05:00.000Z',
        null,
      ).lastInsertRowid,
    )
    const notice = Number(
      insert.run(
        project,
        'notice',
        'claude',
        'Host broken',
        '',
        'The build host is out of disk.',
        'nothing can build until it is fixed',
        0,
        0,
        'notice',
        null,
        null,
        null,
        '2026-11-01T10:00:00.000Z',
        '2026-11-01T10:00:00.000Z',
        null,
      ).lastInsertRowid,
    )
    expect(
      sqlite
        .prepare(
          'SELECT kind, actor, title, request, body, reason, total, done, state, step, href, finishedAt FROM agent_cards ORDER BY id',
        )
        .all(),
    ).toEqual([
      {
        kind: 'tracked',
        actor: 'claude',
        title: 'The release build',
        request: 'let me know when the release is built',
        body: '',
        reason: '',
        total: 4,
        done: 1,
        state: 'running',
        step: 'bundling',
        href: `/projects/${project}`,
        finishedAt: null,
      },
      {
        kind: 'notice',
        actor: 'claude',
        title: 'Host broken',
        request: '',
        body: 'The build host is out of disk.',
        reason: 'nothing can build until it is fixed',
        total: 0,
        done: 0,
        state: 'notice',
        step: null,
        href: null,
        finishedAt: null,
      },
    ])

    // Only the two kinds and the four states are taken, and a project's cards go with it.
    expect(() =>
      insert.run(
        project,
        'other',
        'claude',
        'x',
        '',
        '',
        '',
        0,
        0,
        'running',
        null,
        null,
        null,
        '2026-11-01T11:00:00.000Z',
        '2026-11-01T11:00:00.000Z',
        null,
      ),
    ).toThrow(/CHECK constraint/)
    expect(() =>
      insert.run(
        project,
        'tracked',
        'claude',
        'x',
        '',
        '',
        '',
        0,
        0,
        'done',
        null,
        null,
        null,
        '2026-11-01T11:00:00.000Z',
        '2026-11-01T11:00:00.000Z',
        null,
      ),
    ).toThrow(/CHECK constraint/)
    sqlite.prepare('DELETE FROM projects WHERE id = ?').run(project)
    expect(sqlite.prepare('SELECT count(*) AS n FROM agent_cards').get()).toEqual({ n: 0 })
    expect([tracked, notice].every((id) => Number.isInteger(id))).toBe(true)
    sqlite.close()
  })
})

describe('0060_lane_verdicts_to_stages', () => {
  it('moves approved lanes to Approved and clears every lane call, leaving top-level tickets alone', () => {
    const sqlite = databaseAt('0059_prs_involves_me')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const stage = sqlite.prepare(
      'INSERT INTO stages (project_id, key, name, kind, color, position) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const layout = [
      ['todo', 'To do', 'open'],
      ['in_progress', 'In progress', 'active'],
      ['review', 'In review', 'review'],
      ['approved', 'Approved', 'review'],
      ['done', 'Done', 'done'],
      ['cancelled', 'Cancelled', 'cancelled'],
    ]
    const withApproved = project('with approved')
    layout.forEach((s, i) => stage.run(withApproved, ...s, 'gray', i))
    // No Approved stage here: its lanes stay where they are.
    const without = project('without approved')
    layout.filter((s) => s[0] !== 'approved').forEach((s, i) => stage.run(without, ...s, 'gray', i))

    const insert = sqlite.prepare(
      `INSERT INTO tickets (project_id, parent_id, title, created_by, status, rank, approved_at, approved_by,
         disapproved_at, disapproved_by, closed_by_approval) VALUES (?, ?, ?, 'claude', ?, ?, ?, ?, ?, ?, ?)`,
    )
    const at = '2026-10-01T10:00:00.000Z'
    const add = (
      pid: number,
      parent: number | null,
      title: string,
      status: string,
      call: 'approved' | 'disapproved' | 'closed' | null,
    ) =>
      Number(
        insert.run(
          pid,
          parent,
          title,
          status,
          3,
          call === 'approved' || call === 'closed' ? at : null,
          call === 'approved' || call === 'closed' ? 'enrique' : '',
          call === 'disapproved' ? at : null,
          call === 'disapproved' ? 'enrique' : '',
          call === 'closed' ? 1 : 0,
        ).lastInsertRowid,
      )
    const parent = add(withApproved, null, 'Parent', 'in_progress', null)
    const lane = (title: string, status: string, call: 'approved' | 'disapproved' | 'closed' | null) =>
      add(withApproved, parent, title, status, call)
    const lanes = {
      todo: lane('approved in To do', 'todo', 'approved'),
      active: lane('approved in progress', 'in_progress', 'approved'),
      review: lane('approved in review', 'review', 'approved'),
      inApproved: lane('approved in Approved', 'approved', 'approved'),
      done: lane('approved done', 'done', 'approved'),
      closed: lane('closed on its approval', 'done', 'closed'),
      cancelled: lane('approved then cancelled', 'cancelled', 'approved'),
      rejected: lane('rejected', 'cancelled', 'disapproved'),
      plain: lane('no call', 'in_progress', null),
    }
    const otherParent = add(without, null, 'Other parent', 'in_progress', null)
    const noStage = add(without, otherParent, 'approved, no Approved stage', 'review', 'approved')
    // A PR review (a lane tagged PR) keeps its approval and its place.
    const prReview = add(withApproved, parent, 'PR review', 'done', 'closed')
    sqlite.prepare('UPDATE tickets SET tags = \'["PR"]\' WHERE id = ?').run(prReview)
    // Top-level tickets keep their approval, their stage and their place.
    const topApproved = add(withApproved, null, 'Top approved', 'todo', 'approved')
    const topRejected = add(withApproved, null, 'Top rejected', 'cancelled', 'disapproved')
    const topClosed = add(withApproved, null, 'Top closed', 'done', 'closed')

    const read = (id: number) =>
      sqlite.prepare('SELECT * FROM tickets WHERE id = ?').get(id) as Record<string, unknown>
    const before = [topApproved, topRejected, topClosed, parent, otherParent, prReview].map(read)
    // The stages are not touched by this migration; a later one (0064) only gives Approved its own kind and
    // makes Release done, so the stages are compared as that one leaves them.
    const others = (
      sqlite.prepare('SELECT * FROM stages ORDER BY id').all() as Record<string, unknown>[]
    ).map((s) =>
      s.kind === 'review' && s.key === 'approved'
        ? { ...s, kind: 'approved' }
        : s.kind === 'review' && s.key === 'release'
          ? { ...s, kind: 'done' }
          : s,
    )

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const moved = (id: number) => ({ status: read(id).status, rank: read(id).rank })
    // Approved lanes that were still open or in review move to Approved, unplaced.
    for (const id of [lanes.todo, lanes.active, lanes.review])
      expect(moved(id)).toEqual({ status: 'approved', rank: null })
    // Already in Approved or Done, or cancelled afterwards, or in a project with no Approved stage: kept.
    expect(moved(lanes.inApproved)).toEqual({ status: 'approved', rank: 3 })
    expect(moved(lanes.done)).toEqual({ status: 'done', rank: 3 })
    expect(moved(lanes.closed)).toEqual({ status: 'done', rank: 3 })
    expect(moved(lanes.cancelled)).toEqual({ status: 'cancelled', rank: 3 })
    expect(moved(lanes.rejected)).toEqual({ status: 'cancelled', rank: 3 })
    expect(moved(lanes.plain)).toEqual({ status: 'in_progress', rank: 3 })
    expect(moved(noStage)).toEqual({ status: 'review', rank: 3 })

    // No lane keeps a call, whichever stage it ended in.
    for (const id of [...Object.values(lanes), noStage])
      expect(read(id)).toMatchObject({
        approved_at: null,
        approved_by: '',
        disapproved_at: null,
        disapproved_by: '',
        closed_by_approval: 0,
      })
    // Top-level tickets, parents included, and the PR review are as they were: every column.
    // Later migrations add the workflow column (0065), the merge time (0067) and the folder (20261203165811), null on every ticket that existed.
    const asBefore = (id: number) => {
      const { workflow_preset: workflow, merged_at: mergedAt, folder_id: folder, ...rest } = read(id)
      expect(workflow).toBeNull()
      expect(mergedAt).toBeNull()
      expect(folder).toBeNull()
      return rest
    }
    expect([topApproved, topRejected, topClosed, parent, otherParent, prReview].map(asBefore)).toEqual(before)
    expect(read(prReview)).toMatchObject({ closed_by_approval: 1, approved_by: 'enrique' })
    expect(read(topApproved)).toMatchObject({ approved_by: 'enrique', status: 'todo' })
    expect(read(topClosed)).toMatchObject({ closed_by_approval: 1 })
    expect(sqlite.prepare('SELECT * FROM stages ORDER BY id').all()).toEqual(others)
    sqlite.close()
  })
})

describe('0065_project_workflow', () => {
  it('reads every project that existed as Standard with no tweaks and every ticket as following its project, changing nothing else', () => {
    const sqlite = databaseAt('0064_approved_kind')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const ticket = (projectId: number, title: string) =>
      Number(
        sqlite
          .prepare(
            "INSERT INTO tickets (project_id, title, created_by, complexity) VALUES (?, ?, 'claude', 'high')",
          )
          .run(projectId, title).lastInsertRowid,
      )
    const a = project('first')
    const b = project('second')
    const t = ticket(a, 'one')
    ticket(b, 'two')
    const before = {
      projects: withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
        string,
        unknown
      >[],
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
    }
    expect(columns(sqlite, 'projects')).not.toContain('workflow_preset')
    expect(columns(sqlite, 'tickets')).not.toContain('workflow_preset')

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'projects')).toEqual(
      expect.arrayContaining(['workflow_preset', 'workflow_tweaks']),
    )
    expect(columns(sqlite, 'tickets')).toContain('workflow_preset')
    const projects = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    expect(projects.map((p) => [p.workflow_preset, p.workflow_tweaks])).toEqual([
      ['standard', null],
      ['standard', null],
    ])
    expect(projectsAsTheyWere(projects)).toEqual(projectsAsTheyWere(before.projects))
    const tickets = sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[]
    expect(tickets.map((r) => r.workflow_preset)).toEqual([null, null])
    expect(ticketsAsTheyWere(tickets)).toEqual(ticketsAsTheyWere(before.tickets))
    // The ticket keeps its id and level, and a workflow can be named on it afterwards.
    sqlite.prepare("UPDATE tickets SET workflow_preset = 'light' WHERE id = ?").run(t)
    expect(sqlite.prepare('SELECT workflow_preset, complexity FROM tickets WHERE id = ?').get(t)).toEqual({
      workflow_preset: 'light',
      complexity: 'high',
    })
    sqlite.close()
  })
})

describe('0067_run_report_identity', () => {
  it('keeps every report as it was, with null for its run, cycle and unverified, and gives events an empty model and effort', () => {
    const sqlite = databaseAt('0066_drop_workflow_instruction_edits')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('reports').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, 'work', 'claude')")
        .run(project).lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO ticket_events (ticket_id, project_id, kind, agent, \"by\") VALUES (?, ?, 'span_start', 'hunt', 'claude')",
      )
      .run(ticket, project)
    const report = Number(
      sqlite
        .prepare(
          "INSERT INTO run_reports (project_id, ticket_id, agent, round, confidence, counts, author) VALUES (?, ?, 'hunt', 1, 4, '{\"candidates\":3}', 'claude')",
        )
        .run(project, ticket).lastInsertRowid,
    )
    const before = sqlite.prepare('SELECT * FROM run_reports WHERE id = ?').get(report) as Record<
      string,
      unknown
    >

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const after = sqlite.prepare('SELECT * FROM run_reports WHERE id = ?').get(report) as Record<
      string,
      unknown
    >
    expect(after).toMatchObject({
      confidence: 4,
      counts: '{"candidates":3}',
      run_ref: null,
      review_cycle: null,
      unverified: null,
    })
    expect({
      ...withoutRunFacts([after])[0],
      run_ref: undefined,
      review_cycle: undefined,
      unverified: undefined,
    }).toEqual(before)
    expect(sqlite.prepare('SELECT model, effort FROM ticket_events').all()).toEqual([
      { model: '', effort: '' },
    ])
  })
})

describe('0066_drop_workflow_instruction_edits', () => {
  const tweaks = (sqlite: Database.Database, id: number) =>
    (
      sqlite.prepare('SELECT workflow_tweaks FROM projects WHERE id = ?').get(id) as {
        workflow_tweaks: string | null
      }
    ).workflow_tweaks

  it("strips a step's saved instruction from every preset and keeps the order, rounds, switches and efforts exactly", () => {
    const sqlite = databaseAt('0065_project_workflow')
    const project = (name: string, value: string | null, preset = 'thorough') =>
      Number(
        sqlite
          .prepare('INSERT INTO projects (name, workflow_preset, workflow_tweaks) VALUES (?, ?, ?)')
          .run(name, preset, value).lastInsertRowid,
      )
    const order = [
      'claim',
      'build',
      'spec',
      'gate',
      'review',
      'preview',
      'intent',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ]
    const mixed = project(
      'mixed',
      JSON.stringify({
        standard: {
          steps: {
            build: { instructions: 'x', effort: 'high' },
            spec: { instructions: 'y' },
            preview: { enabled: false, instructions: 'z', effort: 'low' },
          },
          order,
          rounds: { mid: 2, max: 7 },
        },
        light: { steps: { intent: { instructions: 'z' } } },
        maximum: { rounds: { low: 1 }, steps: {} },
      }),
    )
    const clean = project(
      'clean',
      JSON.stringify({ standard: { steps: { build: { effort: 'low' } }, order, rounds: { mid: 2 } } }),
      'light',
    )
    const empty = project('empty', null)
    const text = project('not json', 'not json {', 'light')
    const list = project('a list', '["instructions"]')
    const scalar = project('a string', '"instructions"')
    const odd = project(
      'odd shapes',
      JSON.stringify({
        standard: {
          steps: { build: { instructions: 'x' }, tests: 'instructions', ci: null, push: true, pr: 4 },
          order,
        },
        thorough: 'instructions',
        maximum: ['instructions'],
        light: null,
        extra: { steps: 'instructions' },
      }),
    )
    const before = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]

    migrate(drizzle(sqlite), { migrationsFolder: beforeRoundsKept })

    expect(JSON.parse(tweaks(sqlite, mixed)!)).toEqual({
      standard: {
        steps: {
          build: { effort: 'high' },
          spec: {},
          preview: { enabled: false, effort: 'low' },
        },
        order,
        rounds: { mid: 2, max: 7 },
      },
      light: { steps: { intent: {} } },
      maximum: { rounds: { low: 1 }, steps: {} },
    })
    expect(tweaks(sqlite, mixed)).not.toContain('"instructions"')
    // A row with no instruction is not rewritten at all, and a value that is no object is left as it was.
    expect(tweaks(sqlite, clean)).toBe(
      (before.find((r) => r.id === clean) as { workflow_tweaks: string }).workflow_tweaks,
    )
    expect(tweaks(sqlite, empty)).toBeNull()
    expect(tweaks(sqlite, text)).toBe('not json {')
    expect(tweaks(sqlite, list)).toBe('["instructions"]')
    expect(tweaks(sqlite, scalar)).toBe('"instructions"')
    expect(JSON.parse(tweaks(sqlite, odd)!)).toEqual({
      standard: { steps: { build: {}, tests: 'instructions', ci: null, push: true, pr: 4 }, order },
      thorough: 'instructions',
      maximum: ['instructions'],
      light: null,
      extra: { steps: 'instructions' },
    })
    // Nothing else of any project changed: not its name, its id, its preset.
    const after = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    const withoutTweaks = ({
      workflow_tweaks: _t,
      workflow_custom: _wc,
      workflow_tags: _g,
      resume_template: _rt,
      resume_template_by: _rb,
      resume_template_at: _ra,
      waiting_long_days: _w,
      ...rest
    }: Record<string, unknown>) => rest
    expect(after.map(withoutTweaks)).toEqual(before.map(withoutTweaks))
    expect(after.map((r) => [r.id, r.workflow_preset])).toEqual(before.map((r) => [r.id, r.workflow_preset]))
    sqlite.close()
  })

  it('reads as it should: the reader sees no instruction and the step is as the preset ships it', async () => {
    const { readProjectTweaks } = await import('../lib/workflow')
    const sqlite = databaseAt('0065_project_workflow')
    const id = Number(
      sqlite.prepare('INSERT INTO projects (name, workflow_tweaks) VALUES (?, ?)').run(
        'p',
        JSON.stringify({
          standard: { steps: { build: { instructions: 'only this' }, spec: { effort: 'high' } } },
        }),
      ).lastInsertRowid,
    )
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(readProjectTweaks(JSON.parse(tweaks(sqlite, id)!))).toEqual({
      standard: { steps: { spec: { effort: 'high' } } },
    })
    sqlite.close()
  })
})

describe('0057_alerts', () => {
  it('adds the alert tables beside the rows a board already has, and keeps a board-wide alert unique', () => {
    const sqlite = databaseAt('0056_closed_by_approval')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('kept').lastInsertRowid,
    )
    sqlite
      .prepare("INSERT INTO agent_cards (project_id, kind, actor, title) VALUES (?, 'notice', 'a', 't')")
      .run(project)
    expect(columns(sqlite, 'alerts')).toEqual([])

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'alerts')).toContain('resolvedAt')
    expect(columns(sqlite, 'alert_mutes')).toEqual(['project_id', 'type', 'createdAt'])
    expect(sqlite.prepare('SELECT count(*) AS n FROM agent_cards').get()).toEqual({ n: 1 })
    const insert = sqlite.prepare(
      "INSERT INTO alerts (project_id, type, subject, severity, title) VALUES (?, 'x', '', 'info', 't')",
    )
    insert.run(project)
    expect(() => insert.run(project)).toThrow(/UNIQUE/)
    insert.run(null)
    expect(() => insert.run(null)).toThrow(/UNIQUE/)
    expect(() =>
      sqlite.prepare("INSERT INTO alerts (type, severity, title) VALUES ('y', 'loud', 't')").run(),
    ).toThrow(/CHECK/)
    // A project's alerts and mutes go with it.
    sqlite.prepare('INSERT INTO alert_mutes (project_id, type) VALUES (?, ?)').run(project, 'x')
    sqlite.prepare('DELETE FROM projects WHERE id = ?').run(project)
    expect(sqlite.prepare('SELECT count(*) AS n FROM alert_mutes').get()).toEqual({ n: 0 })
    expect(sqlite.prepare('SELECT count(*) AS n FROM alerts').get()).toEqual({ n: 1 })
  })
})

describe('0058_task_blocked_at', () => {
  it('adds the time a task was tagged blocked, backfilled from its ticket for the tasks already blocked', () => {
    const sqlite = databaseAt('0057_alerts')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('kept').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare(
          "INSERT INTO tickets (project_id, title, created_by, updatedAt) VALUES (?, 't', 'a', '2026-01-02T03:04:05.000Z')",
        )
        .run(project).lastInsertRowid,
    )
    const task = sqlite.prepare(
      'INSERT INTO tasks (ticket_id, text, blocked, blocked_reason) VALUES (?, ?, ?, ?)',
    )
    task.run(ticket, 'waits', 1, 'sign it')
    task.run(ticket, 'plain', 0, '')
    expect(columns(sqlite, 'tasks')).not.toContain('blocked_at')

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(sqlite.prepare('SELECT text, blocked_at FROM tasks ORDER BY id').all()).toEqual([
      { text: 'waits', blocked_at: '2026-01-02T03:04:05.000Z' },
      { text: 'plain', blocked_at: null },
    ])
  })
})

describe('0061_ticket_resumes', () => {
  it('adds the resume table and the project settings, off for every project that existed', () => {
    const sqlite = databaseAt('0060_lane_verdicts_to_stages')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('resumes').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'Kept', 'claude').lastInsertRowid,
    )
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(
      sqlite.prepare('SELECT resume_command, resume_timeout_minutes FROM projects WHERE id = ?').get(project),
    ).toEqual({ resume_command: '', resume_timeout_minutes: 240 })
    sqlite
      .prepare(
        "INSERT INTO ticket_resumes (ticket_id, trigger, state, reason) VALUES (?, 'answer', 'skipped', 'off')",
      )
      .run(ticket)
    expect(() =>
      sqlite
        .prepare("INSERT INTO ticket_resumes (ticket_id, trigger, state) VALUES (?, 'answer', 'lost')")
        .run(ticket),
    ).toThrow(/CHECK/)
    // The process identity is optional: a row without one is as it was.
    sqlite
      .prepare(
        "INSERT INTO ticket_resumes (ticket_id, trigger, state, pid, pid_identity) VALUES (?, 'move', 'running', 1, '12345')",
      )
      .run(ticket)
    expect(sqlite.prepare('SELECT pid_identity FROM ticket_resumes ORDER BY id').all()).toEqual([
      { pid_identity: null },
      { pid_identity: '12345' },
    ])
    // A ticket that goes takes its resumes with it.
    sqlite.prepare('DELETE FROM tickets WHERE id = ?').run(ticket)
    expect(sqlite.prepare('SELECT count(*) AS n FROM ticket_resumes').get()).toEqual({ n: 0 })
    sqlite.close()
  })
})

describe('0061_ticket_resumes', () => {
  it('adds the delivered mark to the posts as empty, and the resume settings and table, keeping every row', () => {
    const sqlite = databaseAt('0060_lane_verdicts_to_stages')
    sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('shop')
    sqlite
      .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (1, 'A ticket', 'enrique')")
      .run()
    sqlite
      .prepare(
        "INSERT INTO updates (ticket_id, author, body, decision, decided_option, decided_at) VALUES (1, 'claude', 'Which?', '[{\"label\":\"A\"}]', 0, '2026-01-01T00:00:00.000Z')",
      )
      .run()
    const before = sqlite.prepare('SELECT * FROM updates').all() as Record<string, unknown>[]
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    const after = sqlite.prepare('SELECT * FROM updates').all() as Record<string, unknown>[]
    expect(after.map((r) => r.answer_delivered)).toEqual([''])
    expect(updatesWithDelivered(after)).toEqual(before)
    expect(sqlite.prepare('SELECT resume_command, resume_timeout_minutes FROM projects').all()).toEqual([
      { resume_command: '', resume_timeout_minutes: 240 },
    ])
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM ticket_resumes').get()).toEqual({ n: 0 })
  })
})

describe('0063_auto_needs', () => {
  it('adds the automatic and held columns to the needs a board already has and a table of dismissals', () => {
    const sqlite = databaseAt('0062_overview_next_to_lost_contact')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('kept').lastInsertRowid,
    )
    const ticket = sqlite.prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, 'a')")
    const lower = Number(ticket.run(project, 'lower').lastInsertRowid)
    const upper = Number(ticket.run(project, 'upper').lastInsertRowid)
    sqlite.prepare('INSERT INTO ticket_needs (ticket_id, needs_id) VALUES (?, ?)').run(upper, lower)
    expect(columns(sqlite, 'ticket_needs')).toEqual(['ticket_id', 'needs_id'])
    expect(columns(sqlite, 'ticket_need_dismissals')).toEqual([])

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    // A need written before is the human's or an agent's: not automatic, and nothing held for it.
    expect(sqlite.prepare('SELECT ticket_id, needs_id, auto, held FROM ticket_needs').all()).toEqual([
      { ticket_id: upper, needs_id: lower, auto: 0, held: '' },
    ])
    expect(columns(sqlite, 'ticket_need_dismissals')).toEqual(['ticket_id', 'needs_id', 'held', 'createdAt'])
    // A dismissal goes with either ticket.
    sqlite
      .prepare('INSERT INTO ticket_need_dismissals (ticket_id, needs_id, held) VALUES (?, ?, ?)')
      .run(upper, lower, 'abc')
    sqlite.prepare('DELETE FROM tickets WHERE id = ?').run(lower)
    expect(sqlite.prepare('SELECT count(*) AS n FROM ticket_need_dismissals').get()).toEqual({ n: 0 })
  })
})

describe('0064_approved_kind', () => {
  it('gives Approved its own kind and makes Release done, changing nothing else', () => {
    const sqlite = databaseAt('0063_auto_needs')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const stage = sqlite.prepare(
      'INSERT INTO stages (project_id, key, name, kind, color, position) VALUES (?, ?, ?, ?, ?, ?)',
    )
    const seed = (pid: number, stages: string[][]) => stages.forEach((s, i) => stage.run(pid, ...s, i))
    // The stages a board with a release stage had: Approved and Release were review stages.
    const layout = [
      ['backlog', 'Backlog', 'open', 'slate'],
      ['bug_found', 'Bug found', 'open', 'rose'],
      ['todo', 'To do', 'open', 'gray'],
      ['in_progress', 'In progress', 'active', 'sky'],
      ['next_release_work', 'Next release work', 'active', 'lime'],
      ['blocked', 'Blocked', 'blocked', 'amber'],
      ['review', 'In review', 'review', 'violet'],
      ['approved', 'Approved', 'review', 'teal'],
      ['release', 'Release', 'review', 'orange'],
      ['done', 'Done', 'done', 'emerald'],
      ['cancelled', 'Cancelled', 'cancelled', 'slate'],
    ]
    const a = project('crossboard')
    seed(a, layout)
    // Other keys with the kind review stay review, whatever they are named.
    const b = project('named otherwise')
    seed(b, [
      ['review', 'In review', 'review', 'violet'],
      ['qa', 'Approved', 'review', 'teal'],
      ['ship', 'Release', 'review', 'orange'],
      ['approved_2', 'Approved too', 'review', 'teal'],
    ])
    // A release stage of another kind, and an approved stage that is not a review one, are kept.
    const c = project('other kinds')
    seed(c, [
      ['approved', 'Approved', 'active', 'teal'],
      ['release', 'Release', 'blocked', 'orange'],
    ])
    const d = project('release done already')
    seed(d, [
      ['approved', 'Approved', 'approved', 'teal'],
      ['release', 'Release', 'done', 'orange'],
    ])
    const ticket = sqlite.prepare(
      'INSERT INTO tickets (project_id, title, created_by, status) VALUES (?, ?, ?, ?)',
    )
    ticket.run(a, 'Waiting for a release', 'claude', 'release')
    const read = (pid: number) =>
      sqlite
        .prepare(
          'SELECT key, name, kind, color, position FROM stages WHERE project_id = ? ORDER BY position, id',
        )
        .all(pid) as { key: string; name: string; kind: string; color: string; position: number }[]
    const before = [a, b, c, d].map(read)

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const after = [a, b, c, d].map(read)
    // Only the kind of the two stages changes: names, colours and places are what they were.
    const changed = (i: number) =>
      after[i]!.flatMap((s, at) =>
        s.kind !== before[i]![at]!.kind ? [`${s.key}:${before[i]![at]!.kind}>${s.kind}`] : [],
      )
    expect(changed(0)).toEqual(['approved:review>approved', 'release:review>done'])
    for (const [i, rows] of after.entries())
      expect(rows.map(({ kind: _k, ...rest }) => rest)).toEqual(
        before[i]!.map(({ kind: _k, ...rest }) => rest),
      )
    expect(after[0]!.map((s) => s.kind)).toEqual([
      'open',
      'open',
      'open',
      'active',
      'active',
      'blocked',
      'review',
      'approved',
      'done',
      'done',
      'cancelled',
    ])
    expect(changed(1)).toEqual([])
    expect(changed(2)).toEqual([])
    expect(changed(3)).toEqual([])
    // A ticket keeps its stage.
    expect(sqlite.prepare('SELECT status FROM tickets').all()).toEqual([{ status: 'release' }])
  })
})

describe('0069_resume_templates', () => {
  it('adds the template columns with defaults, keeps a free-text command as it was, and checks the template ids', () => {
    const sqlite = databaseAt('0066_drop_workflow_instruction_edits')
    sqlite
      .prepare(
        "INSERT INTO projects (name, resume_command, resume_timeout_minutes) VALUES ('shop', 'claude -p', 90)",
      )
      .run()
    const ticket = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (1, 'Kept', 'enrique')")
        .run().lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO ticket_resumes (ticket_id, trigger, state, command) VALUES (?, 'answer', 'succeeded', 'claude')",
      )
      .run(ticket)
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    // A command the human wrote is read back unchanged, and no template is on.
    expect(
      sqlite
        .prepare(
          'SELECT resume_command, resume_timeout_minutes, resume_template, resume_template_by, resume_template_at FROM projects',
        )
        .all(),
    ).toEqual([
      {
        resume_command: 'claude -p',
        resume_timeout_minutes: 90,
        resume_template: '',
        resume_template_by: '',
        resume_template_at: '',
      },
    ])
    expect(
      sqlite.prepare('SELECT template, model, effort, choice, command FROM ticket_resumes').all(),
    ).toEqual([{ template: '', model: '', effort: '', choice: '', command: 'claude' }])
    expect(() => sqlite.prepare("UPDATE projects SET resume_template = 'rm -rf /'").run()).toThrow(/CHECK/)
    sqlite.prepare("UPDATE projects SET resume_template = 'codex-exec'").run()
    expect(sqlite.prepare('SELECT resume_template FROM projects').get()).toEqual({
      resume_template: 'codex-exec',
    })
    sqlite.close()
  })
})

describe('0065_project_workflow (from 0063_auto_needs)', () => {
  it('reads every project that existed as Standard with no tweaks and every ticket as following its project, changing nothing else', () => {
    const sqlite = databaseAt('0063_auto_needs')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const ticket = (projectId: number, title: string) =>
      Number(
        sqlite
          .prepare(
            "INSERT INTO tickets (project_id, title, created_by, complexity) VALUES (?, ?, 'claude', 'high')",
          )
          .run(projectId, title).lastInsertRowid,
      )
    const a = project('first')
    const b = project('second')
    const t = ticket(a, 'one')
    ticket(b, 'two')
    const before = {
      projects: withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
        string,
        unknown
      >[],
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
    }
    expect(columns(sqlite, 'projects')).not.toContain('workflow_preset')
    expect(columns(sqlite, 'tickets')).not.toContain('workflow_preset')

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'projects')).toEqual(
      expect.arrayContaining(['workflow_preset', 'workflow_tweaks']),
    )
    expect(columns(sqlite, 'tickets')).toContain('workflow_preset')
    const projects = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    expect(projects.map((p) => [p.workflow_preset, p.workflow_tweaks])).toEqual([
      ['standard', null],
      ['standard', null],
    ])
    expect(projectsAsTheyWere(projects)).toEqual(projectsAsTheyWere(before.projects))
    const tickets = sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[]
    expect(tickets.map((r) => r.workflow_preset)).toEqual([null, null])
    expect(ticketsAsTheyWere(tickets)).toEqual(ticketsAsTheyWere(before.tickets))
    // The ticket keeps its id and level, and a workflow can be named on it afterwards.
    sqlite.prepare("UPDATE tickets SET workflow_preset = 'light' WHERE id = ?").run(t)
    expect(sqlite.prepare('SELECT workflow_preset, complexity FROM tickets WHERE id = ?').get(t)).toEqual({
      workflow_preset: 'light',
      complexity: 'high',
    })
    sqlite.close()
  })
})

describe('20261202133212_resume_stopped_state', () => {
  it('rebuilds ticket_resumes with the stopped state, keeps its rows and its index, and still refuses other states', () => {
    const sqlite = databaseAt('20261202133045_resume_session')
    sqlite.prepare("INSERT INTO projects (name) VALUES ('shop')").run()
    const ticket = Number(
      sqlite
        .prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (1, 'Kept', 'enrique')")
        .run().lastInsertRowid,
    )
    sqlite
      .prepare(
        "INSERT INTO ticket_resumes (ticket_id, trigger, state, command, session, reason) VALUES (?, 'answer', 'succeeded', 'claude', 'abc', 'resumed session abc')",
      )
      .run(ticket)
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(
      sqlite.prepare('SELECT ticket_id, state, command, session, reason FROM ticket_resumes').all(),
    ).toEqual([
      {
        ticket_id: ticket,
        state: 'succeeded',
        command: 'claude',
        session: 'abc',
        reason: 'resumed session abc',
      },
    ])
    sqlite
      .prepare("INSERT INTO ticket_resumes (ticket_id, trigger, state) VALUES (?, 'answer', 'stopped')")
      .run(ticket)
    expect(() =>
      sqlite
        .prepare("INSERT INTO ticket_resumes (ticket_id, trigger, state) VALUES (?, 'answer', 'waiting')")
        .run(ticket),
    ).toThrow(/CHECK/)
    expect(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ticket_resumes'")
        .all(),
    ).toEqual([{ name: 'ticket_resumes_ticket' }])
    sqlite.close()
  })
})

describe('0067_stage_history_send_backs_merged_at', () => {
  it('only adds: every ticket and event that existed reads as it was, with no invented history', () => {
    const sqlite = databaseAt('0066_drop_workflow_instruction_edits')
    const project = Number(sqlite.prepare("INSERT INTO projects (name) VALUES ('p')").run().lastInsertRowid)
    const ticket = Number(
      sqlite
        .prepare(
          "INSERT INTO tickets (project_id, title, status, created_by, approved_at, approved_by) VALUES (?, 'approved', 'approved', 'enrique', NULL, '')",
        )
        .run(project).lastInsertRowid,
    )
    const event = (kind: string, from: string, to: string) =>
      sqlite
        .prepare(
          "INSERT INTO ticket_events (ticket_id, project_id, kind, agent, by, from_stage, to_stage) VALUES (?, ?, ?, 'board', 'board', ?, ?)",
        )
        .run(ticket, project, kind, from, to)
    event('stage', '', 'todo')
    event('stage', 'review', 'approved')
    event('merge', '', '')
    const before = {
      tickets: sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[],
      events: withoutRunFacts(sqlite.prepare('SELECT * FROM ticket_events ORDER BY id').all()) as Record<
        string,
        unknown
      >[],
    }

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    expect(columns(sqlite, 'tickets')).toContain('merged_at')
    expect(columns(sqlite, 'ticket_events')).toEqual(expect.arrayContaining(['moved_by', 'how']))
    const tickets = sqlite.prepare('SELECT * FROM tickets ORDER BY id').all() as Record<string, unknown>[]
    expect(tickets.map(({ merged_at: m }) => m)).toEqual([null])
    // Tickets gained folder_id in 20261203165811: null on every ticket that existed, so the rows are compared without it.
    expect(tickets.map((t) => t.folder_id)).toEqual([null])
    expect(tickets.map(({ merged_at: _m, folder_id: _f, ...rest }) => rest)).toEqual(before.tickets)
    const events = withoutRunFacts(sqlite.prepare('SELECT * FROM ticket_events ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    expect(events.map((e) => [e.moved_by, e.how])).toEqual([
      ['', ''],
      ['', ''],
      ['', ''],
    ])
    // The migrations after 0067 add the run's model and effort and the stage kinds: '' on these too.
    expect(eventsAsTheyWere(events.map(({ moved_by: _m, how: _h, ...rest }) => rest))).toEqual(before.events)
    expect(sqlite.prepare('SELECT count(*) AS n FROM ticket_send_backs').get()).toEqual({ n: 0 })
  })
})

/**
 * The loader (./migrate.ts) on folders of its own: ./drizzle copied to a temp folder, with entries added after
 * it. A new entry is a file and a journal entry; its `when` is given, not the generate time.
 */
interface Extra {
  tag: string
  when: number
  sql: string
}

/** A copy of ./drizzle up to `lastTag`, with `extra` appended to its journal in the given order. */
function folderWith(lastTag: string, extra: Extra[] = []) {
  const dir = migrationsUpTo(lastTag)
  const journalPath = path.join(dir, 'meta', '_journal.json')
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[]
  }
  for (const e of extra) {
    fs.writeFileSync(path.join(dir, `${e.tag}.sql`), e.sql)
    journal.entries.push({
      idx: journal.entries.length,
      version: '6',
      when: e.when,
      tag: e.tag,
      breakpoints: true,
    })
  }
  fs.writeFileSync(journalPath, JSON.stringify(journal))
  return dir
}

const journalOf = (dir: string) =>
  (
    JSON.parse(fs.readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string; when: number }[]
    }
  ).entries

/** The `when` values recorded as applied, in the order they were recorded. */
const recorded = (sqlite: Database.Database) =>
  (
    sqlite.prepare('SELECT created_at FROM __drizzle_migrations ORDER BY rowid').all() as {
      created_at: number
    }[]
  ).map((r) => Number(r.created_at))

const userTables = (sqlite: Database.Database) =>
  (
    sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((t) => t.name)

const rowCounts = (sqlite: Database.Database, tables: string[]) =>
  Object.fromEntries(
    tables.map((t) => [t, (sqlite.prepare(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n]),
  )

const lastWhen = () => journalOf(folder).at(-1)!.when
const LAST = '0066_drop_workflow_instruction_edits'

describe('applyMigrations on a database at 0056', () => {
  it('applies the entries it does not have, once each, and keeps the rows of the tables it had', () => {
    const dir = folderWith(LAST)
    const sqlite = databaseAt('0056_closed_by_approval')
    sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('kept')
    const tables = userTables(sqlite)
    const before = rowCounts(sqlite, tables)
    expect(recorded(sqlite)).toHaveLength(57)

    const applied = applyMigrations(sqlite, dir)

    expect(applied.map((m) => m.tag)).toEqual(
      journalOf(dir)
        .slice(57)
        .map((e) => e.tag),
    )
    expect(applied.map((m) => m.when)).toEqual(
      journalOf(dir)
        .slice(57)
        .map((e) => e.when),
    )
    expect(applied).toHaveLength(10)
    expect(recorded(sqlite)).toEqual(journalOf(dir).map((e) => e.when))
    const afterFirst = rowCounts(sqlite, tables)
    expect(afterFirst.projects).toBe(before.projects)
    expect(sqlite.prepare('SELECT name FROM projects').all()).toEqual([{ name: 'kept' }])

    // A second run applies nothing: no statement runs again, so no table's row count changes.
    expect(applyMigrations(sqlite, dir)).toEqual([])
    expect(recorded(sqlite)).toHaveLength(journalOf(dir).length)
    expect(rowCounts(sqlite, tables)).toEqual(afterFirst)
  })

  it('leaves a database drizzle migrated to 0056 readable by the loader without a change to its table', () => {
    const dir = folderWith(LAST)
    const sqlite = databaseAt('0056_closed_by_approval')
    const columnsBefore = columns(sqlite, '__drizzle_migrations')
    applyMigrations(sqlite, dir)
    expect(columns(sqlite, '__drizzle_migrations')).toEqual(columnsBefore)
    expect(columnsBefore).toEqual(['id', 'hash', 'created_at'])
  })
})

describe('upgradeLegacyMarker', () => {
  const TAG_0055 = '0055_project_kinds'
  const TAG_0056 = '0056_closed_by_approval'

  const markerOf = (sqlite: Database.Database) =>
    JSON.parse(
      (sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(MIGRATIONS_SEEN) as { value: string })
        .value,
    )

  it('turns an old alert marker into the new shape before the loader, so the migrations it applies stay unannounced', () => {
    const dir = folderWith(LAST)
    const sqlite = databaseAt(TAG_0056)
    // The marker is the 0055 time: 0056 is newer than what the old build had announced, so it is not announced either.
    const at = journalOf(dir).find((e) => e.tag === TAG_0055)!.when
    sqlite
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .run(MIGRATIONS_SEEN, JSON.stringify({ at }))
    const beforeLoader = recorded(sqlite)
    const announced = beforeLoader.filter((when) => when <= at)
    expect(announced.length).toBeGreaterThan(0)
    expect(announced.length).toBeLessThan(beforeLoader.length)

    upgradeLegacyMarker(sqlite)
    expect(markerOf(sqlite)).toEqual({ at, announced })

    applyMigrations(sqlite, dir)
    expect(recorded(sqlite)).toEqual(journalOf(dir).map((e) => e.when))
    // 0056 to 0066 were applied by the boot after the marker: none of them is announced.
    expect(markerOf(sqlite)).toEqual({ at, announced })
    // A second upgrade leaves the new shape alone.
    upgradeLegacyMarker(sqlite)
    expect(markerOf(sqlite)).toEqual({ at, announced })
  })

  it('announces only the migrations at or before the marker time, so a newer row keeps its alert', () => {
    const sqlite = new Database(':memory:')
    sqlite.exec(
      'CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL); CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);',
    )
    for (const when of [100, 200, 300]) {
      sqlite.prepare('INSERT INTO "__drizzle_migrations" (hash, created_at) VALUES (?, ?)').run('h', when)
    }
    sqlite
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .run(MIGRATIONS_SEEN, JSON.stringify({ at: 200 }))

    upgradeLegacyMarker(sqlite)
    expect(markerOf(sqlite)).toEqual({ at: 200, announced: [100, 200] })
  })

  it('leaves a marker whose value is not JSON as it is, and does not throw', () => {
    const sqlite = new Database(':memory:')
    sqlite.exec(
      'CREATE TABLE settings (key text PRIMARY KEY, value text NOT NULL); CREATE TABLE "__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric);',
    )
    sqlite.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(MIGRATIONS_SEEN, 'not json')

    expect(() => upgradeLegacyMarker(sqlite)).not.toThrow()
    expect(sqlite.prepare('SELECT value FROM settings WHERE key = ?').get(MIGRATIONS_SEEN)).toEqual({
      value: 'not json',
    })
  })

  it('does nothing and does not throw on a fresh database with no settings table', () => {
    const sqlite = new Database(':memory:')
    expect(() => upgradeLegacyMarker(sqlite)).not.toThrow()
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([])
  })
})

describe('applyMigrations order', () => {
  it('applies in journal order, whatever the names sort to and the order the files were written in', () => {
    const base = Number(lastWhen())
    const extra: Extra[] = [
      { tag: '20261127093100_z_first', when: base + 3000, sql: 'CREATE TABLE step_one (n INTEGER);' },
      { tag: '20261127093012_a_second', when: base + 2000, sql: 'CREATE TABLE step_two (n INTEGER);' },
      { tag: '20261127093050_m_third', when: base + 1000, sql: 'CREATE TABLE step_three (n INTEGER);' },
    ]
    const dir = folderWith(LAST, extra)
    const sqlite = databaseAt(LAST)
    expect(applyMigrations(sqlite, dir).map((m) => m.tag)).toEqual(extra.map((e) => e.tag))
    expect(recorded(sqlite).slice(-3)).toEqual(extra.map((e) => e.when))
    expect(userTables(sqlite)).toEqual(expect.arrayContaining(['step_one', 'step_two', 'step_three']))
  })

  it('gives the same result on two runs over the same folder', () => {
    const base = Number(lastWhen())
    const extra: Extra[] = [
      { tag: '20261127093100_b', when: base + 2000, sql: 'CREATE TABLE twice_b (n INTEGER);' },
      { tag: '20261127093012_a', when: base + 1000, sql: 'CREATE TABLE twice_a (n INTEGER);' },
    ]
    const dir = folderWith(LAST, extra)
    const first = databaseAt(LAST)
    const second = databaseAt(LAST)
    expect(applyMigrations(first, dir)).toEqual(applyMigrations(second, dir))
    expect(recorded(first)).toEqual(recorded(second))
  })
})

describe('applyMigrations with a `when` older than the newest applied', () => {
  it('applies it, where drizzle would skip it, and records it', () => {
    const base = Number(journalOf(folder).find((e) => e.tag === LAST)!.when)
    // Just before 0066's `when`, the newest applied: older than it, and no entry's own.
    const older = base - 500
    const newer = base + 1000
    const extra: Extra[] = [
      { tag: '20261127093012_a', when: older, sql: 'CREATE TABLE late_a (n INTEGER);' },
      { tag: '20261127093100_b', when: newer, sql: 'CREATE TABLE late_b (n INTEGER);' },
    ]
    const dir = folderWith(LAST, extra)

    // drizzle's own migrate() on a database at 0066: the older entry is skipped without an error.
    const drizzleDb = databaseAt(LAST)
    migrate(drizzle(drizzleDb), { migrationsFolder: dir })
    expect(recorded(drizzleDb)).not.toContain(older)
    expect(userTables(drizzleDb)).not.toContain('late_a')

    const sqlite = databaseAt(LAST)
    expect(applyMigrations(sqlite, dir).map((m) => m.tag)).toEqual(['20261127093012_a', '20261127093100_b'])
    expect(recorded(sqlite)).toContain(older)
    expect(userTables(sqlite)).toEqual(expect.arrayContaining(['late_a', 'late_b']))
  })
})

describe('applyMigrations with timestamp and numbered names together', () => {
  const extra = (base: number): Extra[] => [
    { tag: '20261127093012_add_x', when: base + 1000, sql: 'CREATE TABLE mixed_x (n INTEGER);' },
    { tag: '20261127093100_add_y', when: base + 2000, sql: 'CREATE TABLE mixed_y (n INTEGER);' },
  ]

  it('applies every entry in journal order on a fresh database', () => {
    const dir = folderWith(LAST, extra(Number(lastWhen())))
    const sqlite = new Database(':memory:')
    expect(applyMigrations(sqlite, dir).map((m) => m.tag)).toEqual(journalOf(dir).map((e) => e.tag))
    expect(recorded(sqlite)).toEqual(journalOf(dir).map((e) => e.when))
  })

  it('applies only the two timestamp entries on a database at 0066', () => {
    const dir = folderWith(LAST, extra(Number(lastWhen())))
    const sqlite = databaseAt(LAST)
    expect(applyMigrations(sqlite, dir).map((m) => m.tag)).toEqual([
      '20261127093012_add_x',
      '20261127093100_add_y',
    ])
    expect(recorded(sqlite)).toEqual(journalOf(dir).map((e) => e.when))
  })
})

describe('two branches each adding one migration', () => {
  const base = Number(lastWhen())
  const branchA: Extra = {
    tag: '20261127093012_branch_a',
    when: base + 1000,
    sql: 'CREATE TABLE from_a (n INTEGER);',
  }
  const branchB: Extra = {
    tag: '20261127093100_branch_b',
    when: base + 2000,
    sql: 'CREATE TABLE from_b (n INTEGER);',
  }

  it.each([
    ['A then B', [branchA, branchB]],
    ['B then A', [branchB, branchA]],
  ])('applies both on a database at 0066, merged %s', (_order, merged) => {
    const dir = folderWith(LAST, merged)
    const sqlite = databaseAt(LAST)
    expect(applyMigrations(sqlite, dir).map((m) => m.tag)).toEqual(merged.map((e) => e.tag))
    expect(userTables(sqlite)).toEqual(expect.arrayContaining(['from_a', 'from_b']))
    const whens = journalOf(dir).map((e) => e.when)
    expect(new Set(whens).size).toBe(whens.length)
    expect(recorded(sqlite)).toEqual(whens)
  })
})

describe('0066_drop_workflow_instruction_edits (from 0065_project_workflow)', () => {
  const tweaks = (sqlite: Database.Database, id: number) =>
    (
      sqlite.prepare('SELECT workflow_tweaks FROM projects WHERE id = ?').get(id) as {
        workflow_tweaks: string | null
      }
    ).workflow_tweaks

  it("strips a step's saved instruction from every preset and keeps the order, rounds, switches and efforts exactly", () => {
    const sqlite = databaseAt('0065_project_workflow')
    const project = (name: string, value: string | null, preset = 'thorough') =>
      Number(
        sqlite
          .prepare('INSERT INTO projects (name, workflow_preset, workflow_tweaks) VALUES (?, ?, ?)')
          .run(name, preset, value).lastInsertRowid,
      )
    const order = [
      'claim',
      'build',
      'spec',
      'gate',
      'review',
      'preview',
      'intent',
      'push',
      'pr',
      'ci',
      'summary',
      'handoff',
    ]
    const mixed = project(
      'mixed',
      JSON.stringify({
        standard: {
          steps: {
            build: { instructions: 'x', effort: 'high' },
            spec: { instructions: 'y' },
            preview: { enabled: false, instructions: 'z', effort: 'low' },
          },
          order,
          rounds: { mid: 2, max: 7 },
        },
        light: { steps: { intent: { instructions: 'z' } } },
        maximum: { rounds: { low: 1 }, steps: {} },
      }),
    )
    const clean = project(
      'clean',
      JSON.stringify({ standard: { steps: { build: { effort: 'low' } }, order, rounds: { mid: 2 } } }),
      'light',
    )
    const empty = project('empty', null)
    const text = project('not json', 'not json {', 'light')
    const list = project('a list', '["instructions"]')
    const scalar = project('a string', '"instructions"')
    const odd = project(
      'odd shapes',
      JSON.stringify({
        standard: {
          steps: { build: { instructions: 'x' }, tests: 'instructions', ci: null, push: true, pr: 4 },
          order,
        },
        thorough: 'instructions',
        maximum: ['instructions'],
        light: null,
        extra: { steps: 'instructions' },
      }),
    )
    const before = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]

    migrate(drizzle(sqlite), { migrationsFolder: beforeRoundsKept })

    expect(JSON.parse(tweaks(sqlite, mixed)!)).toEqual({
      standard: {
        steps: {
          build: { effort: 'high' },
          spec: {},
          preview: { enabled: false, effort: 'low' },
        },
        order,
        rounds: { mid: 2, max: 7 },
      },
      light: { steps: { intent: {} } },
      maximum: { rounds: { low: 1 }, steps: {} },
    })
    expect(tweaks(sqlite, mixed)).not.toContain('"instructions"')
    // A row with no instruction is not rewritten at all, and a value that is no object is left as it was.
    expect(tweaks(sqlite, clean)).toBe(
      (before.find((r) => r.id === clean) as { workflow_tweaks: string }).workflow_tweaks,
    )
    expect(tweaks(sqlite, empty)).toBeNull()
    expect(tweaks(sqlite, text)).toBe('not json {')
    expect(tweaks(sqlite, list)).toBe('["instructions"]')
    expect(tweaks(sqlite, scalar)).toBe('"instructions"')
    expect(JSON.parse(tweaks(sqlite, odd)!)).toEqual({
      standard: { steps: { build: {}, tests: 'instructions', ci: null, push: true, pr: 4 }, order },
      thorough: 'instructions',
      maximum: ['instructions'],
      light: null,
      extra: { steps: 'instructions' },
    })
    // Nothing else of any project changed: not its name, its id, its preset.
    const after = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    const withoutTweaks = ({
      workflow_tweaks: _t,
      workflow_custom: _c,
      workflow_tags: _g,
      resume_template: _rt,
      resume_template_by: _rb,
      resume_template_at: _ra,
      waiting_long_days: _w,
      ...rest
    }: Record<string, unknown>) => rest
    expect(after.map(withoutTweaks)).toEqual(before.map(withoutTweaks))
    expect(after.map((r) => [r.id, r.workflow_preset])).toEqual(before.map((r) => [r.id, r.workflow_preset]))
    sqlite.close()
  })

  it('reads as it should: the reader sees no instruction and the step is as the preset ships it', async () => {
    const { readProjectTweaks } = await import('../lib/workflow')
    const sqlite = databaseAt('0065_project_workflow')
    const id = Number(
      sqlite.prepare('INSERT INTO projects (name, workflow_tweaks) VALUES (?, ?)').run(
        'p',
        JSON.stringify({
          standard: { steps: { build: { instructions: 'only this' }, spec: { effort: 'high' } } },
        }),
      ).lastInsertRowid,
    )
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(readProjectTweaks(JSON.parse(tweaks(sqlite, id)!))).toEqual({
      standard: { steps: { spec: { effort: 'high' } } },
    })
    sqlite.close()
  })
})

describe('20261202125431_project_custom_workflows', () => {
  it('gives every project an empty list of its own workflows and keeps what the workflow columns held', () => {
    const sqlite = databaseAt('0066_drop_workflow_instruction_edits')
    const project = (name: string, preset: string, tweaks: string | null) =>
      Number(
        sqlite
          .prepare('INSERT INTO projects (name, workflow_preset, workflow_tweaks) VALUES (?, ?, ?)')
          .run(name, preset, tweaks).lastInsertRowid,
      )
    const a = project('plain', 'standard', null)
    const b = project('tweaked', 'thorough', JSON.stringify({ light: { rounds: { mid: 2 } } }))
    const t = Number(
      sqlite
        .prepare(
          "INSERT INTO tickets (project_id, title, created_by, workflow_preset) VALUES (?, 't', 'a', 'light')",
        )
        .run(b).lastInsertRowid,
    )
    expect(columns(sqlite, 'projects')).not.toContain('workflow_custom')
    const before = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]

    migrate(drizzle(sqlite), { migrationsFolder: beforeRoundsKept })

    expect(columns(sqlite, 'projects')).toContain('workflow_custom')
    const after = withoutPrincipal(sqlite.prepare('SELECT * FROM projects ORDER BY id').all()) as Record<
      string,
      unknown
    >[]
    expect(after.map((r) => r.workflow_custom)).toEqual([null, null])
    // Later migrations gave projects a resume template (0069): empty on every project that existed.
    expect(after.map((r) => [r.resume_template, r.resume_template_by, r.resume_template_at])).toEqual([
      ['', '', ''],
      ['', '', ''],
    ])
    // The waiting-long setting (the migration after 0069) gave every project that existed its default, 3 days.
    expect(after.map((r) => r.waiting_long_days)).toEqual([3, 3])
    expect(
      after.map(
        ({
          workflow_custom: _c,
          workflow_tags: _g,
          resume_template: _rt,
          resume_template_by: _rb,
          resume_template_at: _ra,
          waiting_long_days: _w,
          ...rest
        }) => rest,
      ),
    ).toEqual(before)
    expect(after.map((r) => [r.id, r.workflow_preset])).toEqual([
      [a, 'standard'],
      [b, 'thorough'],
    ])
    expect(sqlite.prepare('SELECT workflow_preset FROM tickets WHERE id = ?').get(t)).toEqual({
      workflow_preset: 'light',
    })
    sqlite.close()
  })
})

describe('the journal and the workflow migrations after the overview migration', () => {
  const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number; when: number; tag: string }[]
  }

  it('numbers the entries in a row and has each later than the one before, or a board that ran the earlier ones would skip it', () => {
    journal.entries.forEach((e, i) => {
      expect(e.idx).toBe(i)
      // Numbered up to 0069; a migration drizzle-kit wrote since is named by its timestamp, and so is its snapshot.
      if (/^\d{4}_/.test(e.tag)) expect(e.tag.slice(0, 4)).toBe(String(i).padStart(4, '0'))
      else expect(e.tag).toMatch(/^\d{14}_[\w-]+$/)
      expect(fs.existsSync(path.join(folder, `${e.tag}.sql`)), e.tag).toBe(true)
      // The older entries are not all snapshotted (there is none for 0047): the ones from 0058 on are.
      if (i >= 58)
        expect(fs.existsSync(path.join(folder, 'meta', `${e.tag.split('_')[0]}_snapshot.json`)), e.tag).toBe(
          true,
        )
      if (i > 0) expect(e.when, e.tag).toBeGreaterThan(journal.entries[i - 1]!.when)
    })
  })

  it('chains the snapshots: each one names the one before it', () => {
    let prev: string | null = null
    for (const e of journal.entries.slice(58)) {
      const snap = JSON.parse(
        fs.readFileSync(path.join(folder, 'meta', `${e.tag.split('_')[0]}_snapshot.json`), 'utf8'),
      ) as { id: string; prevId: string }
      if (prev !== null) expect(snap.prevId, e.tag).toBe(prev)
      prev = snap.id
    }
  })

  it('applies the workflow migrations at once to a board that ran every migration of dev up to the overview one, with rows, and keeps them', () => {
    const sqlite = databaseAt('0063_auto_needs')
    const project = Number(
      sqlite
        .prepare(
          "INSERT INTO projects (name, resume_command, resume_timeout_minutes) VALUES ('p', 'run it', 90)",
        )
        .run().lastInsertRowid,
    )
    const ticket = Number(
      sqlite.prepare("INSERT INTO tickets (project_id, title, created_by) VALUES (?, 't', 'a')").run(project)
        .lastInsertRowid,
    )
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(columns(sqlite, 'projects')).toEqual(
      expect.arrayContaining([
        'resume_command',
        'workflow_preset',
        'workflow_tweaks',
        'workflow_custom',
        'workflow_tags',
      ]),
    )
    expect(
      sqlite
        .prepare(
          'SELECT resume_command, resume_timeout_minutes, workflow_preset, workflow_tweaks, workflow_custom, workflow_tags FROM projects WHERE id = ?',
        )
        .get(project),
    ).toEqual({
      resume_command: 'run it',
      resume_timeout_minutes: 90,
      workflow_preset: 'standard',
      workflow_tweaks: null,
      workflow_custom: null,
      workflow_tags: null,
    })
    expect(sqlite.prepare('SELECT title, workflow_preset FROM tickets WHERE id = ?').get(ticket)).toEqual({
      title: 't',
      workflow_preset: null,
    })
    sqlite.close()
  })
})

describe('20261203205351_project_principal_kind', () => {
  it('gives every project a principal among its kinds, and moves only the untouched Standard of a project with no software kind', () => {
    const sqlite = databaseAt('20261202133212_resume_stopped_state')
    const add = (kinds: string, preset: string) =>
      Number(
        sqlite
          .prepare('INSERT INTO projects (name, kinds, workflow_preset) VALUES (?, ?, ?)')
          .run(`p ${kinds}`, kinds, preset).lastInsertRowid,
      )
    const music = add('["music"]', 'standard')
    const mixed = add('["software","music"]', 'standard')
    const writing = add('["writing"]', 'standard')
    const chosen = add('["research"]', 'light')
    const several = add('["life","art"]', 'standard')
    const software = add('["software"]', 'standard')

    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('20261203205351_project_principal_kind') })

    const rows = sqlite.prepare('SELECT id, principal_kind, workflow_preset FROM projects').all() as {
      id: number
      principal_kind: string
      workflow_preset: string
    }[]
    const by = (id: number) => rows.find((r) => r.id === id)!
    expect(
      [by(music), by(mixed), by(writing), by(chosen), by(several), by(software)].map((r) => r.principal_kind),
    ).toEqual(['music', 'software', 'writing', 'research', 'art', 'software'])
    expect(
      [by(music), by(mixed), by(writing), by(chosen), by(several), by(software)].map(
        (r) => r.workflow_preset,
      ),
    ).toEqual(['music', 'standard', 'writing', 'light', 'art', 'standard'])
    sqlite.close()
  })
})

describe('20261205085605_retired_kind_presets', () => {
  it('maps the nine retired kind ids to standard in projects and tickets, and leaves the levels and content alone', () => {
    const sqlite = databaseAt('20261203205351_project_principal_kind')
    const retired = [
      'writing',
      'music',
      'art',
      'video',
      'research',
      'lawyer',
      'accountant',
      'cybersecurity',
      'life',
    ]
    const kept = ['light', 'standard', 'thorough', 'maximum', 'content']
    const presets = [...retired, ...kept]
    const projectIds = presets.map((preset) =>
      Number(
        sqlite
          .prepare('INSERT INTO projects (name, kinds, workflow_preset) VALUES (?, ?, ?)')
          .run(`p ${preset}`, '["music"]', preset).lastInsertRowid,
      ),
    )
    const ticketIds = presets.map((preset, i) =>
      Number(
        sqlite
          .prepare('INSERT INTO tickets (project_id, title, created_by, workflow_preset) VALUES (?, ?, ?, ?)')
          .run(projectIds[i], `t ${preset}`, 'claude', preset).lastInsertRowid,
      ),
    )
    // The earlier migration only wrote kind ids for projects that are not software: that is the rows the new one reads.
    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('20261205085605_retired_kind_presets') })

    const projectPresets = sqlite
      .prepare(
        'SELECT id, workflow_preset FROM projects WHERE id IN (' + projectIds.join(',') + ') ORDER BY id',
      )
      .all() as { id: number; workflow_preset: string }[]
    expect(projectPresets.map((r) => r.workflow_preset)).toEqual([...retired.map(() => 'standard'), ...kept])
    const ticketPresets = sqlite
      .prepare(
        'SELECT id, workflow_preset FROM tickets WHERE id IN (' + ticketIds.join(',') + ') ORDER BY id',
      )
      .all() as { id: number; workflow_preset: string }[]
    expect(ticketPresets.map((r) => r.workflow_preset)).toEqual([...retired.map(() => 'standard'), ...kept])
    sqlite.close()
  })
})

describe('20261213045327_cynical_ink (the report on/off column)', () => {
  it('turns rows stored as off into off with a daily schedule, and rows with a cadence into on, keeping the rest', () => {
    const sqlite = databaseAt('20261207044900_chemical_lady_bullseye')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const off = project('off')
    const daily = project('daily')
    const weekly = project('weekly')
    const insert = sqlite.prepare(
      `INSERT INTO report_settings (project_id, prompt, template, cadence, weekday, shift_start, shift_end, workdays, alert_minutes, format, since)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    insert.run(off, 'p off', '# T off', 'off', 3, '08:00', '16:30', '[1,2,3]', 15, 'file', '')
    insert.run(daily, 'p daily', '', 'daily', 5, '09:00', '17:00', '[1,2,3,4,5]', 30, 'text', '2026-12-01')
    insert.run(weekly, 'p weekly', '', 'weekly', 2, '10:00', '18:00', '[1,2,3,4,5]', 45, 'text', '2026-11-30')
    const read = () =>
      sqlite
        .prepare(
          'SELECT project_id, prompt, template, weekday, shift_start, shift_end, workdays, alert_minutes, format, since FROM report_settings ORDER BY project_id',
        )
        .all()
    const before = read()

    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('20261213045327_cynical_ink') })

    const rows = sqlite
      .prepare('SELECT project_id, enabled, cadence FROM report_settings ORDER BY project_id')
      .all()
    expect(rows).toEqual([
      { project_id: off, enabled: 0, cadence: 'daily' },
      { project_id: daily, enabled: 1, cadence: 'daily' },
      { project_id: weekly, enabled: 1, cadence: 'weekly' },
    ])
    expect(read()).toEqual(before)
    // A row written after it, with nothing set, is off with a daily schedule.
    const fresh = project('fresh')
    sqlite.prepare('INSERT INTO report_settings (project_id) VALUES (?)').run(fresh)
    expect(
      sqlite.prepare('SELECT enabled, cadence FROM report_settings WHERE project_id = ?').get(fresh),
    ).toEqual({ enabled: 0, cadence: 'daily' })
    sqlite.close()
  })
})

describe('20261223221500_ticket_rows_follow_project', () => {
  it("moves the timeline, send-backs, run reports and workflow changes of a ticket to the ticket's project, keeping the rest", () => {
    const sqlite = databaseAt('20261222120014_resume_run_cli')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const from = project('from')
    const to = project('to')
    // The ticket moved with its repo to `to`, and its rows stayed in `from`.
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(to, 'moved', 'enrique').lastInsertRowid,
    )
    const other = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(from, 'stays', 'enrique').lastInsertRowid,
    )
    sqlite
      .prepare('INSERT INTO ticket_events (ticket_id, project_id, kind, agent, by) VALUES (?, ?, ?, ?, ?)')
      .run(ticket, from, 'stage', 'claude', 'enrique')
    sqlite
      .prepare('INSERT INTO ticket_events (ticket_id, project_id, kind, agent, by) VALUES (?, ?, ?, ?, ?)')
      .run(other, from, 'stage', 'claude', 'enrique')
    sqlite
      .prepare(
        'INSERT INTO ticket_send_backs (ticket_id, project_id, from_stage, to_stage, by) VALUES (?, ?, ?, ?, ?)',
      )
      .run(ticket, from, 'review', 'in_progress', 'enrique')
    sqlite
      .prepare('INSERT INTO run_reports (project_id, ticket_id, agent, author) VALUES (?, ?, ?, ?)')
      .run(from, ticket, 'builder', 'builder')
    sqlite
      .prepare('INSERT INTO workflow_changes (project_id, ticket_id, changed_by, role) VALUES (?, ?, ?, ?)')
      .run(from, ticket, 'enrique', 'human')
    sqlite
      .prepare(
        'INSERT INTO workflow_changes (project_id, ticket_id, changed_by, role) VALUES (?, NULL, ?, ?)',
      )
      .run(from, 'enrique', 'human')
    const projectOf = (table: string) =>
      (
        sqlite.prepare(`SELECT project_id FROM ${table} WHERE ticket_id = ?`).all(ticket) as {
          project_id: number
        }[]
      ).map((r) => r.project_id)

    migrate(drizzle(sqlite), {
      migrationsFolder: migrationsUpTo('20261223221500_ticket_rows_follow_project'),
    })

    expect(projectOf('ticket_events')).toEqual([to])
    expect(projectOf('ticket_send_backs')).toEqual([to])
    expect(projectOf('run_reports')).toEqual([to])
    expect(projectOf('workflow_changes')).toEqual([to])
    // A row of a ticket that stayed, and a project-level change with no ticket, keep their project.
    expect(sqlite.prepare('SELECT project_id FROM ticket_events WHERE ticket_id = ?').all(other)).toEqual([
      { project_id: from },
    ])
    expect(sqlite.prepare('SELECT project_id FROM workflow_changes WHERE ticket_id IS NULL').all()).toEqual([
      { project_id: from },
    ])
    sqlite.close()
  })
})

describe('20261223223000_lanes_follow_their_parent', () => {
  it('makes a lane whose parent is in another project top-level, and keeps every lane of its own project', () => {
    const sqlite = databaseAt('20261223221500_ticket_rows_follow_project')
    const project = (name: string) =>
      Number(sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run(name).lastInsertRowid)
    const from = project('from')
    const to = project('to')
    const ticket = (projectId: number, title: string, parentId: number | null = null) =>
      Number(
        sqlite
          .prepare(
            'INSERT INTO tickets (project_id, title, created_by, parent_id, rank) VALUES (?, ?, ?, ?, ?)',
          )
          .run(projectId, title, 'enrique', parentId, parentId ? 1 : null).lastInsertRowid,
      )
    const parent = ticket(from, 'parent')
    const split = ticket(to, 'split lane', parent)
    const kept = ticket(from, 'kept lane', parent)
    const topLevel = ticket(to, 'top level')
    const read = () =>
      sqlite.prepare('SELECT id, project_id, parent_id, rank FROM tickets ORDER BY id').all() as {
        id: number
        project_id: number
        parent_id: number | null
        rank: number | null
      }[]
    const before = read()

    migrate(drizzle(sqlite), { migrationsFolder: migrationsUpTo('20261223223000_lanes_follow_their_parent') })

    expect(read()).toEqual(
      before.map((row) => (row.id === split ? { ...row, parent_id: null, rank: null } : row)),
    )
    expect(read().find((row) => row.id === kept)).toMatchObject({ project_id: from, parent_id: parent })
    expect(read().find((row) => row.id === topLevel)).toMatchObject({ project_id: to, parent_id: null })
    sqlite.close()
  })
})

describe('20261224010000_replies_of_deleted_threads', () => {
  it('removes the replies and review comments whose post or review result is gone, and keeps the rest', () => {
    const sqlite = databaseAt('20261223223000_lanes_follow_their_parent')
    const project = Number(
      sqlite.prepare('INSERT INTO projects (name) VALUES (?)').run('replies').lastInsertRowid,
    )
    const ticket = Number(
      sqlite
        .prepare('INSERT INTO tickets (project_id, title, created_by) VALUES (?, ?, ?)')
        .run(project, 'thread', 'enrique').lastInsertRowid,
    )
    const post = Number(
      sqlite
        .prepare('INSERT INTO updates (ticket_id, author, body) VALUES (?, ?, ?)')
        .run(ticket, 'enrique', 'post').lastInsertRowid,
    )
    const comment = sqlite.prepare(
      'INSERT INTO comments (parent_type, parent_id, author, body) VALUES (?, ?, ?, ?)',
    )
    const live = Number(comment.run('update', post, 'claude', 'live reply').lastInsertRowid)
    const orphanReply = Number(comment.run('update', post + 1000, 'claude', 'orphan reply').lastInsertRowid)
    const orphanReview = Number(
      comment.run('review', 999999, 'claude', 'orphan review comment').lastInsertRowid,
    )

    migrate(drizzle(sqlite), {
      migrationsFolder: migrationsUpTo('20261224010000_replies_of_deleted_threads'),
    })

    const left = (sqlite.prepare('SELECT id FROM comments ORDER BY id').all() as { id: number }[]).map(
      (r) => r.id,
    )
    expect(left).toEqual([live])
    expect(left).not.toContain(orphanReply)
    expect(left).not.toContain(orphanReview)
    sqlite.close()
  })

  it('keeps the attachments of the replies it removes as uploads nothing holds, so the sweep deletes their files', () => {
    const sqlite = databaseAt('20261223223000_lanes_follow_their_parent')
    const orphanReply = Number(
      sqlite
        .prepare('INSERT INTO comments (parent_type, parent_id, author, body) VALUES (?, ?, ?, ?)')
        .run('update', 999999, 'claude', 'orphan reply').lastInsertRowid,
    )
    const file = sqlite
      .prepare(
        "INSERT INTO attachments (comment_id, name, mime, size, stored_as, uploaded_by) VALUES (?, 'secret.txt', 'text/plain', 1, 'kept-file.txt', 'claude')",
      )
      .run(orphanReply)
    const fileId = Number(file.lastInsertRowid)

    migrate(drizzle(sqlite), {
      migrationsFolder: migrationsUpTo('20261224010000_replies_of_deleted_threads'),
    })

    // The reply is gone, but the record of its file is not: the attachment stays, held by nothing.
    expect(sqlite.prepare('SELECT id FROM comments').all()).toEqual([])
    expect(
      sqlite.prepare('SELECT id, comment_id, stored_as FROM attachments').all() as {
        id: number
        comment_id: number | null
        stored_as: string
      }[],
    ).toEqual([{ id: fileId, comment_id: null, stored_as: 'kept-file.txt' }])
    sqlite.close()
  })
})

describe('20261229124753_striped_vivisector (agent characters)', () => {
  it('gives every agent there already a character of its own in its project, and keeps its picture', () => {
    const journal = JSON.parse(fs.readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
      entries: { tag: string }[]
    }
    const at = journal.entries.findIndex((e) => e.tag.startsWith('20261229124753_'))
    const sqlite = databaseAt(journal.entries[at - 1]!.tag)
    sqlite.exec(`
      INSERT INTO projects (id, name) VALUES (1, 'one'), (2, 'two');
      INSERT INTO attachments (id, name, mime, size, stored_as, uploaded_by) VALUES (7, 'f.png', 'image/png', 1, 'f', 'e');
      INSERT INTO agents (id, project_id, name, avatar_id, created_by) VALUES
        (1, 1, 'spec', NULL, 'e'), (2, 2, 'spec', NULL, 'e'), (3, 1, 'builder', 7, 'e'), (9, 1, 'env', NULL, 'e');
    `)
    migrate(drizzle(sqlite), { migrationsFolder: folder })
    expect(sqlite.prepare('SELECT id, avatar_id, character FROM agents ORDER BY id').all()).toEqual([
      { id: 1, avatar_id: null, character: 'die' },
      { id: 2, avatar_id: null, character: 'die' },
      { id: 3, avatar_id: 7, character: 'ball' },
      { id: 9, avatar_id: null, character: 'pawn' },
    ])
  })
})

describe('20261230024348_keep_saved_review_rounds', () => {
  const order = ['claim', 'build', 'gate', 'review', 'intent', 'push', 'pr', 'summary', 'handoff']
  const custom = (id: string, base: string, rounds?: object) => {
    const tweak = { order, ...(rounds && { rounds }) }
    return { id, name: id, base, tweak, seed: { order }, mergeCheck: false }
  }

  /** What each workflow of the stored project gives per complexity, as the board reads it. */
  const roundsOf = (tweaks: unknown, customs: unknown) => ({
    ...Object.fromEntries(
      (['light', 'standard', 'thorough'] as const).map((id) => [
        id,
        resolveWorkflow(id, readProjectTweaks(tweaks)[id]).rounds,
      ]),
    ),
    ...Object.fromEntries(
      readCustomWorkflows(customs).map((c) => [c.id, resolveWorkflow(customSource(c), c.tweak).rounds]),
    ),
  })

  it('keeps the rounds of every saved workflow, and leaves the presets nobody changed to the new numbers', () => {
    const sqlite = databaseAt('20261229124753_striped_vivisector')
    const add = sqlite.prepare(
      'INSERT INTO projects (name, workflow_preset, workflow_tweaks, workflow_custom, workflow_tags) VALUES (?, ?, ?, ?, ?)',
    )
    const customs = [
      custom('custom-aaaaaaaaaa', 'light'),
      custom('custom-bbbbbbbbbb', 'standard'),
      custom('custom-cccccccccc', 'standard', { high: 1 }),
      custom('custom-dddddddddd', 'standard', { mid: 2 }),
      custom('custom-eeeeeeeeee', 'thorough'),
    ]
    const tweaks = { light: { rounds: { mid: 2 } }, standard: { rounds: { high: 5 } } }
    const tags = { Bug: 'custom-aaaaaaaaaa' }
    add.run(
      'saved',
      'custom-bbbbbbbbbb',
      JSON.stringify(tweaks),
      JSON.stringify(customs),
      JSON.stringify(tags),
    )
    add.run(
      'other edits',
      'light',
      JSON.stringify({ light: { steps: { preview: { enabled: false } } } }),
      null,
      null,
    )
    add.run('untouched', 'standard', null, null, null)
    add.run('not json', 'light', 'not json {', '"custom"', null)
    const snapshot = (more: object) =>
      JSON.stringify({
        workflowPreset: 'custom-bbbbbbbbbb',
        workflowTweaks: tweaks,
        workflowCustom: customs,
        ...more,
      })
    sqlite
      .prepare(
        "INSERT INTO workflow_changes (project_id, old_value, new_value, changed_by, role, state) VALUES (1, ?, ?, 'o', 'orchestrator', 'pending')",
      )
      .run(snapshot({ workflowPreset: 'light', workflowTags: null }), snapshot({ workflowTags: tags }))
    const before = sqlite.prepare('SELECT * FROM projects ORDER BY id').all() as Record<
      string,
      string | null
    >[]

    migrate(drizzle(sqlite), { migrationsFolder: folder })

    const after = sqlite.prepare('SELECT * FROM projects ORDER BY id').all() as Record<
      string,
      string | null
    >[]
    const read = (v: string | null) => (v === null ? null : JSON.parse(v))
    expect(roundsOf(read(after[0]!.workflow_tweaks!), read(after[0]!.workflow_custom!))).toEqual({
      light: { low: 0, mid: 2, high: 2, max: 3 },
      standard: { low: 0, mid: 1, high: 5, max: 10 },
      thorough: { low: 0, mid: 2, high: 4, max: 11 },
      'custom-aaaaaaaaaa': { low: 0, mid: 1, high: 2, max: 3 },
      'custom-bbbbbbbbbb': { low: 0, mid: 1, high: 3, max: 10 },
      'custom-cccccccccc': { low: 0, mid: 1, high: 1, max: 10 },
      'custom-dddddddddd': { low: 0, mid: 2, high: 3, max: 10 },
      'custom-eeeeeeeeee': { low: 0, mid: 2, high: 4, max: 11 },
    })
    // Reset still returns a copy to what it was made with, and nothing but the rounds is written.
    const saved = read(after[0]!.workflow_custom!) as ReturnType<typeof custom>[]
    expect(saved.map((c) => (c.seed as { rounds?: object }).rounds)).toEqual([
      { high: 2 },
      { high: 3 },
      { high: 3 },
      { high: 3 },
      undefined,
    ])
    expect(
      saved.map(({ tweak: { order: o }, seed: _s, ...rest }) => ({ ...rest, tweak: { order: o } })),
    ).toEqual(customs.map(({ tweak: { order: o }, seed: _s, ...rest }) => ({ ...rest, tweak: { order: o } })))
    expect(after[0]!.workflow_tags).toBe(before[0]!.workflow_tags)
    expect(after[0]!.workflow_preset).toBe(before[0]!.workflow_preset)
    expect(after.slice(1)).toEqual(before.slice(1))
    expect(roundsOf(read(after[1]!.workflow_tweaks!), null).light).toEqual({
      low: 0,
      mid: 1,
      high: 1,
      max: 3,
    })
    expect(roundsOf(null, null).standard).toEqual({ low: 0, mid: 1, high: 1, max: 10 })

    // The history holds the same workflows: the change it records can still be reverted, to the same numbers.
    const change = sqlite.prepare('SELECT old_value, new_value FROM workflow_changes').get() as {
      old_value: string
      new_value: string
    }
    expect(change.new_value).toBe(
      JSON.stringify({
        workflowPreset: after[0]!.workflow_preset,
        workflowTweaks: read(after[0]!.workflow_tweaks!),
        workflowCustom: saved,
        workflowTags: tags,
      }),
    )
    const old = JSON.parse(change.old_value)
    expect(old.workflowPreset).toBe('light')
    expect(roundsOf(old.workflowTweaks, old.workflowCustom)).toEqual(
      roundsOf(read(after[0]!.workflow_tweaks!), saved),
    )
    sqlite.close()
  })
})

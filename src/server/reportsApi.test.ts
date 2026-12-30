import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

import { timeOfDay } from '#/lib/format'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-reports-api-'))
process.env.DATA_DIR = tmp

let dbm: typeof import('#/db')
let handle: (request: Request) => Promise<Response>
let reports: typeof import('./reports')
beforeAll(async () => {
  dbm = await import('#/db')
  reports = await import('./reports')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`. A bearer token is an agent.
  const guarded = guard(({ request }: { request: Request }) =>
    api.handle(request, request.headers.has('authorization') ? 'claude' : 'enrique'),
  )
  handle = (request) => guarded({ request })
})

const newProject = (name: string) => dbm.db.insert(dbm.schema.projects).values({ name }).returning().get().id

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const res = await handle(
    new Request(`http://localhost${pathname}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  return { status: res.status, body: (await res.json()) as any }
}

let rpcId = 0
async function mcp(method: string, params: Record<string, unknown> = {}) {
  const { handleMcp } = await import('./mcp')
  const res = await handleMcp(
    new Request('http://localhost/api/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    }),
    'claude',
  )
  return ((await res.json()) as { result: any }).result
}
const tool = async (name: string, args: Record<string, unknown>) => {
  const result = await mcp('tools/call', { name, arguments: args })
  expect(result.isError, result.content[0].text).toBeFalsy()
  return JSON.parse(result.content[0].text)
}
const toolList = async () =>
  (await mcp('tools/list')).tools as { name: string; description: string; inputSchema: any }[]

describe('the daily summary is gone', () => {
  it('has no summary routes, and the day carries no summaries', async () => {
    const p = newProject('no-summaries')
    expect((await call('POST', '/api/daily/summaries', { projectId: p, body: 'hi' })).status).toBe(404)
    expect((await call('POST', '/api/daily/summaries/generate', { projectId: p })).status).toBe(404)
    const day = await call('GET', `/api/daily?date=2026-10-04&projectId=${p}`)
    expect(day.status).toBe(200)
    expect(Object.keys(day.body).sort()).toEqual(['activity', 'date', 'projects'])
  })

  it('daily_report returns the activity without summaries', async () => {
    const p = newProject('daily-report')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'daily' })
    const day = await tool('daily_report', { projectId: p })
    expect(day.activity.map((a: { text: string }) => a.text)).toContain(
      `turned the report on (daily by ${timeOfDay('17:00')}, text)`,
    )
    expect(day).not.toHaveProperty('summaries')
    const described = (await toolList()).find((t) => t.name === 'daily_report')!
    expect(described.description).not.toMatch(/summar/i)
  })

  it('post_daily_summary posts the current period’s report, like post_report', async () => {
    const p = newProject('alias')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'daily' })
    const posted = await tool('post_daily_summary', { projectId: p, body: 'Shipped the export.' })
    const current = reports.listReports(p).current!
    expect(posted).toMatchObject({
      projectId: p,
      period: current,
      body: 'Shipped the export.',
      author: 'claude',
    })
    expect(reports.reportVersions(p, current).map((r) => r.body)).toEqual(['Shipped the export.'])
    const described = (await toolList()).find((t) => t.name === 'post_daily_summary')!
    expect(described.description).toMatch(/post_report/)
  })
})

describe('report settings over REST', () => {
  it('answer every field, take any subset, and no longer know dueTime', async () => {
    const p = newProject('rest-settings')
    const fresh = await call('GET', `/api/projects/${p}/report-settings`)
    expect(fresh.body).toMatchObject({
      projectId: p,
      enabled: false,
      cadence: 'daily',
      weekday: 5,
      shiftStart: '09:00',
      shiftEnd: '17:00',
      workdays: [1, 2, 3, 4, 5],
      alertMinutes: 30,
      format: 'text',
      templateIsDefault: true,
      pending: [],
    })
    expect(fresh.body).not.toHaveProperty('dueTime')

    const patched = await call('PATCH', `/api/projects/${p}/report-settings`, {
      cadence: 'weekly',
      weekday: 4,
      shiftStart: '08:30',
      shiftEnd: '16:45',
      workdays: [1, 2, 3, 4],
      alertMinutes: 0,
    })
    expect(patched.status).toBe(200)
    const read = await call('GET', `/api/projects/${p}/report-settings`)
    expect(read.body).toEqual(patched.body)
    expect(read.body).toMatchObject({
      cadence: 'weekly',
      weekday: 4,
      shiftStart: '08:30',
      shiftEnd: '16:45',
      workdays: [1, 2, 3, 4],
      alertMinutes: 0,
    })
  })

  it('turn the report off and on with enabled, keeping the schedule, and still take cadence off', async () => {
    const p = newProject('rest-on-off')
    const url = `/api/projects/${p}/report-settings`
    await call('PATCH', url, { cadence: 'weekly', weekday: 3, shiftEnd: '16:00', workdays: [1, 2, 3] })
    const schedule = { cadence: 'weekly', weekday: 3, shiftEnd: '16:00', workdays: [1, 2, 3] }
    expect((await call('GET', url)).body).toMatchObject({ enabled: true, ...schedule })

    expect((await call('PATCH', url, { enabled: false })).body).toMatchObject({ enabled: false, ...schedule })
    expect((await call('GET', url)).body).toMatchObject({ enabled: false, ...schedule })
    const list = (await call('GET', `/api/projects/${p}/reports`)).body
    expect(list).toMatchObject({ enabled: false, current: null, periods: [] })
    expect((await call('PATCH', url, { enabled: true })).body).toMatchObject({ enabled: true, ...schedule })

    // What callers sent before enabled existed.
    expect((await call('PATCH', url, { cadence: 'off' })).body).toMatchObject({ enabled: false, ...schedule })
    expect((await call('PATCH', url, { cadence: 'daily' })).body).toMatchObject({
      enabled: true,
      cadence: 'daily',
    })
    expect((await call('PATCH', url, { enabled: false, cadence: 'weekly' })).body).toMatchObject({
      enabled: false,
      cadence: 'weekly',
    })
    for (const bad of [
      { enabled: 'false' },
      { enabled: 1 },
      { enabled: null },
      { enabled: true, cadence: 'off' },
    ]) {
      const res = await call('PATCH', url, bad)
      expect(res.status, JSON.stringify(bad)).toBe(400)
    }
    expect((await call('GET', url)).body).toMatchObject({ enabled: false, cadence: 'weekly' })
    expect(JSON.stringify((await call('GET', url)).body)).not.toContain('"cadence":"off"')
  })

  it('read a row still stored with the cadence off as off with a daily schedule', async () => {
    const p = newProject('rest-legacy-off')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'weekly', weekday: 2 })
    dbm.db
      .update(dbm.schema.reportSettings)
      .set({ cadence: 'off' as never, enabled: true })
      .where(eq(dbm.schema.reportSettings.projectId, p))
      .run()
    const read = await call('GET', `/api/projects/${p}/report-settings`)
    expect(read.status).toBe(200)
    expect(read.body).toMatchObject({ enabled: false, cadence: 'daily', weekday: 2 })
  })

  it('refuse invalid shift settings with a 400 and change nothing', async () => {
    const p = newProject('rest-invalid')
    const before = (await call('GET', `/api/projects/${p}/report-settings`)).body
    for (const patch of [
      { shiftStart: '7:00' },
      { shiftEnd: '24:00' },
      { workdays: [] },
      { workdays: [0, 1] },
      { workdays: [1, 8] },
      { alertMinutes: -5 },
      { shiftStart: '17:00', shiftEnd: '09:00' },
      { dueTime: '18:00' },
    ]) {
      const res = await call('PATCH', `/api/projects/${p}/report-settings`, patch)
      expect(res.status, JSON.stringify(patch)).toBe(400)
    }
    expect((await call('GET', `/api/projects/${p}/report-settings`)).body).toEqual(before)
  })

  it('store a template verbatim', async () => {
    const p = newProject('rest-template')
    const template = '## Shipped\n\n- what went out\n\n## Next\n'
    await call('PATCH', `/api/projects/${p}/report-settings`, { template })
    expect((await call('GET', `/api/projects/${p}/report-settings`)).body).toMatchObject({
      template,
      templateIsDefault: false,
    })
  })
})

describe('report settings over MCP', () => {
  it('get_report_settings has the template and the shift', async () => {
    const p = newProject('mcp-settings')
    const s = await tool('get_report_settings', { projectId: p })
    expect(s).toMatchObject({
      shiftStart: '09:00',
      shiftEnd: '17:00',
      workdays: [1, 2, 3, 4, 5],
      alertMinutes: 30,
    })
    expect(s.template).toMatch(/## Done[\s\S]*## Next/)
  })

  it('set_report_settings takes every field and says prompt and template are the human’s call', async () => {
    const set = (await toolList()).find((t) => t.name === 'set_report_settings')!
    for (const field of [
      'prompt',
      'template',
      'enabled',
      'cadence',
      'weekday',
      'shiftStart',
      'shiftEnd',
      'workdays',
      'alertMinutes',
      'format',
    ])
      expect(set.inputSchema.properties, field).toHaveProperty(field)
    expect(set.inputSchema.properties).not.toHaveProperty('dueTime')
    expect(set.description).toMatch(/only when the human asked for that change in this conversation/)

    const p = newProject('mcp-set')
    const s = await tool('set_report_settings', { projectId: p, template: '## A\n', shiftEnd: '18:30' })
    expect(s).toMatchObject({ template: '## A\n', shiftEnd: '18:30', updatedBy: 'claude' })
  })

  it('refuse a field the board does not take, naming it, and change nothing, as the REST route does', async () => {
    const { handleMcp } = await import('./mcp')
    const p = newProject('mcp-unknown-field')
    const before = (await call('GET', `/api/projects/${p}/report-settings`)).body
    for (const field of [{ dueTime: '18:30' }, { shift_end: '18:30' }]) {
      const res = await handleMcp(
        new Request('http://localhost/api/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: ++rpcId,
            method: 'tools/call',
            params: { name: 'set_report_settings', arguments: { projectId: p, ...field } },
          }),
        }),
        'claude',
      )
      const reply = (await res.json()) as { result?: { isError?: boolean }; error?: { message: string } }
      const [name] = Object.keys(field)
      // Refused either as a tool error or as a protocol error, and the message names the field.
      expect(reply.result?.isError === true || reply.error !== undefined, name).toBe(true)
      expect(JSON.stringify(reply), name).toContain(name)
    }
    expect((await call('GET', `/api/projects/${p}/report-settings`)).body).toEqual(before)
    // The schema the agent sees says the same: no field beyond the ones it names.
    const set = (await toolList()).find((t) => t.name === 'set_report_settings')!
    expect(set.inputSchema.additionalProperties).toBe(false)
  })

  it('turn the report off and on through set_report_settings, cadence off included', async () => {
    const p = newProject('mcp-on-off')
    await tool('set_report_settings', { projectId: p, cadence: 'weekly', weekday: 4 })
    expect(await tool('set_report_settings', { projectId: p, enabled: false })).toMatchObject({
      enabled: false,
      cadence: 'weekly',
      weekday: 4,
    })
    expect(await tool('set_report_settings', { projectId: p, cadence: 'daily' })).toMatchObject({
      enabled: true,
      cadence: 'daily',
    })
    expect(await tool('set_report_settings', { projectId: p, cadence: 'off' })).toMatchObject({
      enabled: false,
      cadence: 'daily',
    })
    expect(await tool('get_report_settings', { projectId: p })).toMatchObject({
      enabled: false,
      cadence: 'daily',
    })
  })

  it('say on/off is enabled and the cadence is the schedule, in the tools and the session rhythm', async () => {
    const tools = await toolList()
    const about = (name: string) => tools.find((t) => t.name === name)!.description
    expect(about('get_report_settings')).toMatch(/enabled \(whether the report is on/)
    expect(about('set_report_settings')).toMatch(/enabled turns the report on or off/)
    expect(about('set_report_settings')).toMatch(/cadence off is still taken as enabled false/)
    const set = tools.find((t) => t.name === 'set_report_settings')!
    expect(set.inputSchema.properties.enabled.type).toBe('boolean')
    expect(set.inputSchema.properties.cadence.enum).toEqual(['daily', 'weekly', 'off'])
    const { instructions } = await mcp('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    })
    expect(instructions).toMatch(/get_report_settings: enabled true/)
  })

  it('describe reportDue on get_summary and check_inbox, and off and generating on list_reports', async () => {
    const tools = await toolList()
    const about = (name: string) => tools.find((t) => t.name === name)!.description
    expect(about('get_summary')).toMatch(/reportDue/)
    expect(about('check_inbox')).toMatch(/reportDue/)
    expect(about('list_reports')).toMatch(/off:/)
    expect(about('list_reports')).toMatch(/generating/)
  })
})

describe('report routes the Daily page builds on', () => {
  it('answer, before their work is done, with nothing rather than something made up', async () => {
    const p = newProject('routes')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'daily' })
    // Without a cadence there is no period for claude to write.
    expect(
      (await call('POST', `/api/projects/${newProject('routes-off')}/reports/generate`, {})).status,
    ).toBe(400)
    // What it lists depends on the clock: reportDue.test.ts sets it.
    expect((await call('GET', '/api/report-due')).body).toHaveProperty('items')
    // Tracked from today on, the project was not asked for a report on Oct 4 (reportsOverview.test.ts has more).
    const overview = (await call('GET', '/api/reports/overview?date=2026-10-04')).body
    expect(overview.date).toBe('2026-10-04')
    expect(overview.projects.find((x: { id: number }) => x.id === p)).toMatchObject({
      name: 'routes',
      period: '2026-10-04',
      status: 'off',
      report: null,
      versions: 0,
    })
    expect((await call('GET', '/api/reports/overview?date=soon')).status).toBe(400)
    expect((await call('GET', `/api/projects/${p}/pushed-today`)).body).toMatchObject({
      commits: 0,
      added: 0,
      removed: 0,
      repos: [],
    })
    expect((await call('GET', `/api/projects/${p}/report-settings/changes`)).body).toEqual([])
    expect((await call('GET', `/api/projects/${p}/report-settings/changes?field=nope`)).status).toBe(400)
    expect((await call('GET', '/api/report-settings/changes/987654')).status).toBe(404)
    expect((await call('GET', `/api/projects/${p}/reports`)).body).toMatchObject({
      generating: null,
      generateError: null,
    })
  })

  it('refuse a from or to the calendar does not have, rather than rolling it over into the next month', async () => {
    const p = newProject('calendar-days')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'daily' })
    for (const day of ['2026-02-30', '2026-04-31', '2025-02-29'])
      for (const query of [`from=${day}&to=2026-05-31`, `from=2025-01-01&to=${day}`]) {
        const res = await call('GET', `/api/projects/${p}/reports?${query}`, undefined, 'agent')
        expect(res.status, query).toBe(400)
        expect(res.body.error).toMatch(/(from|to) must be a date/)
      }
    const leap = await call('GET', `/api/projects/${p}/reports?from=2028-02-29&to=2028-02-29`)
    expect(leap.status).toBe(200)
    expect(leap.body.periods.map((x: { period: string }) => x.period)).toEqual(['2028-02-29'])
  })

  it('let only the human accept or revert a change of the prompt or template', async () => {
    for (const action of ['accept', 'revert'])
      expect(
        (await call('POST', `/api/report-settings/changes/1/${action}`, undefined, 'agent')).status,
      ).toBe(403)
  })

  it('give agents the local path of a report file', async () => {
    const p = newProject('agent-files')
    await call('PATCH', `/api/projects/${p}/report-settings`, { cadence: 'daily', format: 'file' })
    const file = path.join(tmp, 'today.pdf')
    fs.writeFileSync(file, '%PDF-1.4 test')
    const posted = await reports.postReport(p, { files: [file] }, 'claude')
    const list = (await call('GET', `/api/projects/${p}/reports`, undefined, 'agent')).body
    // A report is a report: nothing says it was something else standing in for one.
    expect(list.periods[0].report).not.toHaveProperty('source')
    const fromList = list.periods[0].report.attachments[0]
    const fromVersions = (
      await call('GET', `/api/projects/${p}/reports/${posted.period}`, undefined, 'agent')
    ).body[0].attachments[0]
    for (const a of [fromList, fromVersions]) {
      expect(a.path).toBeTruthy()
      expect(fs.readFileSync(a.path, 'utf8')).toBe('%PDF-1.4 test')
    }
  })

  it('put reportDue next to the summary and the inbox', async () => {
    const p = newProject('report-due')
    expect((await call('GET', `/api/summary?projectId=${p}`)).body.projects[0]).toHaveProperty(
      'reportDue',
      null,
    )
    expect((await call('GET', `/api/projects/${p}/inbox`)).body).toMatchObject({ count: 0, reportDue: null })
  })
})

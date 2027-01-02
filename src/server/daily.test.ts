import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-daily-'))
process.env.DATA_DIR = tmp

let daily: typeof import('./daily')
let handle: (request: Request) => Promise<Response>
let handleMcp: (request: Request, actor: string) => Promise<Response>

beforeAll(async () => {
  daily = await import('./daily')
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  // As the server answers: an HttpError becomes its status with `{error}`.
  const guarded = guard(({ request }: { request: Request }) => api.handle(request, 'enrique'))
  handle = (request) => guarded({ request })
  handleMcp = (await import('./mcp')).handleMcp
}, 300_000)

// A day the calendar does not have, or one that is not a day at all: refused by name, not rolled over.
const NOT_A_DAY = ['2026-11-31', '2026-02-29', '2026-13-01', '2026-00-10', 'yesterday', '2026-1-1']

describe('the daily report', () => {
  it('refuses a date that is not a day of the calendar, naming it, rather than another day', () => {
    for (const date of NOT_A_DAY) {
      expect(() => daily.dailyReport(date), date).toThrow(/date must be a date, YYYY-MM-DD/)
    }
    expect(daily.dailyReport('2026-11-30')).toMatchObject({ date: '2026-11-30', activity: [] })
    expect(daily.dailyReport('2028-02-29')).toMatchObject({ date: '2028-02-29', activity: [] })
  })

  it('answers GET /api/daily with a 400 naming the date for a day that does not exist', async () => {
    for (const date of NOT_A_DAY) {
      const res = await handle(new Request(`http://localhost/api/daily?date=${date}`))
      expect(res.status, date).toBe(400)
      expect(JSON.stringify(await res.json()), date).toMatch(/date/)
    }
    const ok = await handle(new Request('http://localhost/api/daily?date=2026-11-30'))
    expect(ok.status).toBe(200)
    expect((await ok.json()).date).toBe('2026-11-30')
  })

  it('answers the daily_report tool with the refusal, not an internal error', async () => {
    for (const date of ['2026-11-31', '2026-13-01', 'yesterday']) {
      const res = await handleMcp(
        new Request('http://localhost/api/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'daily_report', arguments: { date } },
          }),
        }),
        'claude',
      )
      const { result } = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }
      expect(result.isError, date).toBe(true)
      expect(result.content[0]!.text, date).toMatch(/date must be a date, YYYY-MM-DD/)
    }
  })

  it('names the ticket a line is about and its project, so it can be opened, and none for a ticket deleted since', async () => {
    const { createProject } = await import('./projects')
    const { createTicket, deleteTicket } = await import('./features')
    const project = createProject({ name: 'Lines', kinds: ['music'] }, 'enrique')
    const kept = createTicket(project.id, { title: 'Kept' }, 'enrique')
    const gone = createTicket(project.id, { title: 'Gone' }, 'enrique')
    await deleteTicket(gone.id, 'enrique')
    const rows = daily.dailyReport(daily.today(), project.id).activity
    const of = (text: string) => rows.find((a) => a.text.startsWith(text))?.ticket
    expect(of(`created ticket #${kept.id}`)).toEqual({ projectId: project.id, title: 'Kept' })
    expect(of(`created ticket #${gone.id}`)).toBeNull()
    expect(of('created project')).toBeNull()
  })
})

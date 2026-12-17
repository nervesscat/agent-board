import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

// The config reads DATA_DIR when it loads: point it at a throwaway folder before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-bug-reports-'))
process.env.DATA_DIR = tmp

let reports: typeof import('./bugReports')

/** A fetch that records each POST and answers with `status`. */
function collector(status = 202) {
  const calls: { url: string; body: any }[] = []
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    return new Response(null, { status })
  }) as typeof fetch
  return { calls, fetchImpl }
}

beforeAll(async () => {
  reports = await import('./bugReports')
})

beforeEach(() => {
  fs.rmSync(path.join(tmp, 'reports'), { recursive: true, force: true })
  delete process.env.REPORTS_URL
})

describe('the consent switch', () => {
  it('is off, and not configured, with no collector URL', () => {
    expect(reports.reportsSettings()).toEqual({ enabled: false, configured: false, queued: 0 })
  })

  it('turns on and off, and says whether the collector is configured', () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    expect(reports.setReportsEnabled(true)).toEqual({ enabled: true, configured: true, queued: 0 })
    expect(reports.reportsSettings().enabled).toBe(true)
    expect(reports.setReportsEnabled(false).enabled).toBe(false)
  })
})

describe('the preview', () => {
  it('is the exact body that would be sent, scrubbed: no token, no home name, no e-mail', () => {
    fs.mkdirSync(path.join(tmp, 'logs'), { recursive: true })
    fs.writeFileSync(
      path.join(tmp, 'logs', 'board.err.log'),
      'boot with Bearer abc123def456ghi789 from /home/alice/app\n{"title":"Pay rent","status":"todo"}\n',
    )
    const body = reports.previewBody({ kind: 'bug', message: 'Mail bob@example.org fails', title: '' })
    const text = JSON.stringify(body)
    expect(text).not.toContain('abc123def456ghi789')
    expect(text).not.toContain('alice')
    expect(text).not.toContain('bob@example.org')
    expect(text).not.toContain('Pay rent')
    expect(body.logLines.join('\n')).toContain('[removed]')
    expect(body).toMatchObject({ kind: 'bug', mode: 'board' })
  })
})

describe('sending a bug report', () => {
  it('sends it at once even while the switch is off, and leaves the switch off', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    const { calls, fetchImpl } = collector(202)
    const result = await reports.sendBugReport({ message: 'It froze', title: 'Freeze' }, { fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].url).toBe('https://reports.example.com/api/reports')
    expect(calls[0].body).toMatchObject({ kind: 'bug', message: 'It froze', title: 'Freeze' })
    expect(reports.reportsSettings().enabled).toBe(false)
  })

  it('is refused with a reason when the collector is not configured', async () => {
    await expect(reports.sendBugReport({ message: 'x' }, {})).rejects.toMatchObject({ status: 409 })
  })

  it('is refused with a reason, and not kept, when the collector refuses it as too big (413)', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    const { calls, fetchImpl } = collector(413)
    await expect(reports.sendBugReport({ message: 'It froze' }, { fetch: fetchImpl })).rejects.toMatchObject({
      status: 422,
    })
    // Sent once with its log lines and once without them (the retry), then dropped: nothing waits in the outbox.
    expect(calls).toHaveLength(2)
    expect(calls[1].body.logLines).toEqual([])
    expect(reports.reportsSettings().queued).toBe(0)
  })

  it('keeps a bug report queued when the collector cannot be reached', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    const { fetchImpl } = collector(503)
    const result = await reports.sendBugReport({ message: 'It froze' }, { fetch: fetchImpl })
    expect(result.state).toBe('queued')
    expect(reports.reportsSettings().queued).toBe(1)
  })
})

describe('a crash on the board', () => {
  it('writes nothing and sends nothing while the switch is off', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    const { calls, fetchImpl } = collector(202)
    const result = await reports.captureCrash(new Error('boom'), { fetch: fetchImpl })
    expect(result.state).toBe('off')
    expect(calls).toHaveLength(0)
    expect(fs.existsSync(path.join(tmp, 'reports', 'outbox'))).toBe(false)
  })

  it('is written to the outbox and sent with the stack and the log lines, when the switch is on', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    reports.setReportsEnabled(true)
    const { calls, fetchImpl } = collector(202)
    const result = await reports.captureCrash(new Error('boom at /home/alice/x.ts'), { fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].body).toMatchObject({ kind: 'crash', mode: 'board' })
    expect(calls[0].body.message).toBe('boom at ~/x.ts')
    expect(calls[0].body.stack).toContain('Error: boom')
    expect(calls[0].body.title).toBeUndefined()
  })
})

describe('a crash with no usable message', () => {
  it('is sent as an unknown error when its message is only spaces', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    reports.setReportsEnabled(true)
    const { calls, fetchImpl } = collector(202)
    const result = await reports.captureCrash(new Error('   '), { fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].body.message).toBe('unknown error')
  })

  it('is sent as an unknown error when its value has no text form, instead of being dropped', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    reports.setReportsEnabled(true)
    const { calls, fetchImpl } = collector(202)
    const result = await reports.captureCrash(Object.create(null), { fetch: fetchImpl })
    expect(result.state).toBe('sent')
    expect(calls[0].body.message).toBe('unknown error')
  })
})

describe('a crash the outbox cannot keep', () => {
  it('resolves with a state and does not throw: the crash hook would call it again on its own rejection', async () => {
    process.env.REPORTS_URL = 'https://reports.example.com'
    reports.setReportsEnabled(true)
    // The outbox is a file, so a report cannot be written to it.
    fs.mkdirSync(path.join(tmp, 'reports'), { recursive: true })
    fs.writeFileSync(path.join(tmp, 'reports', 'outbox'), 'not a folder')
    const result = await reports.captureCrash(new Error('boom'), { fetch: collector(202).fetchImpl })
    expect(result.state).toBe('failed')
  })
})

describe('the routes', () => {
  it('refuse an agent and answer the human', async () => {
    const { api } = await import('./api')
    const { api: guard } = await import('./http')
    // As the server answers: a bearer token is an agent, anything else the human.
    const guarded = guard(({ request }: { request: Request }) =>
      api.handle(request, request.headers.has('authorization') ? 'claude' : 'human'),
    )
    const agent = await guarded({
      request: new Request('http://localhost/api/reports/settings', {
        headers: { authorization: 'Bearer token-of-test' },
      }),
    })
    expect(agent.status).toBe(403)
    const human = await guarded({ request: new Request('http://localhost/api/reports/settings') })
    expect(human.status).toBe(200)
    expect(await human.json()).toMatchObject({ enabled: false })
  })
})

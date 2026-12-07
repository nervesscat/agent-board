import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-folder-tools-')))
process.env.DATA_DIR = path.join(tmp, 'data')

let dbm: typeof import('#/db')
let projectId: number
let otherProjectId: number
let masters: { id: number; path: string }
let theirs: { id: number; path: string }

beforeAll(async () => {
  dbm = await import('#/db')
  const { createProject } = await import('./projects')
  const { createFolder } = await import('./projectFolders')
  projectId = createProject({ name: 'Studio', kinds: ['music'] }, 'enrique').id
  otherProjectId = createProject({ name: 'Law', kinds: ['lawyer'] }, 'enrique').id
  const dir = (name: string) => {
    const p = path.join(tmp, name)
    fs.mkdirSync(p, { recursive: true })
    return p
  }
  masters = createFolder(projectId, { name: 'Masters', path: dir('masters') }, 'enrique')
  theirs = createFolder(otherProjectId, { name: 'Drafts', path: dir('drafts') }, 'enrique')
}, 60_000)

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
    api.handle(request, actor),
  )
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers: {
      accept: 'application/json, text/event-stream',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const res = await handle({ request, actor: as === 'agent' ? 'claude' : 'enrique' })
  return { status: res.status, body: (await res.json()) as any }
}

async function tool(name: string, args: Record<string, unknown>) {
  const res = await call(
    'POST',
    '/api/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    'agent',
  )
  const { result } = res.body as { result: { isError?: boolean; content: { text: string }[] } }
  return { error: !!result.isError, text: result.content[0]!.text }
}

const folderOfTicket = (ticketId: number) =>
  dbm.db
    .select({ folderId: dbm.schema.tickets.folderId })
    .from(dbm.schema.tickets)
    .where(eq(dbm.schema.tickets.id, ticketId))
    .get()?.folderId ?? null

describe('create_ticket and update_ticket name a folder of the ticket project', () => {
  it('create_ticket with folderId stores the folder, and get_ticket shows it', async () => {
    const created = await tool('create_ticket', { projectId, title: 'mix it', folderId: masters.id })
    expect(created.error).toBe(false)
    const t = JSON.parse(created.text)
    expect(folderOfTicket(t.id)).toBe(masters.id)
    const read = (await call('GET', `/api/tickets/${t.id}`)).body
    expect(read.folder).toEqual({ id: masters.id, name: 'Masters', path: masters.path })
  })

  it('create_ticket with a folder of another project is refused and creates no ticket', async () => {
    const res = await tool('create_ticket', { projectId, title: 'wrong folder', folderId: theirs.id })
    expect(res).toMatchObject({ error: true, text: expect.stringMatching(/folder/) })
    const titles = dbm.db
      .select()
      .from(dbm.schema.tickets)
      .all()
      .map((t) => t.title)
    expect(titles).not.toContain('wrong folder')
  })

  it('update_ticket sets the folder, a null clears it, and another project folder is refused', async () => {
    const t = JSON.parse((await tool('create_ticket', { projectId, title: 'record it' })).text)
    expect(folderOfTicket(t.id)).toBeNull()
    expect((await tool('update_ticket', { ticketId: t.id, folderId: masters.id })).error).toBe(false)
    expect(folderOfTicket(t.id)).toBe(masters.id)
    expect((await tool('update_ticket', { ticketId: t.id, folderId: theirs.id })).error).toBe(true)
    expect(folderOfTicket(t.id)).toBe(masters.id)
    expect((await tool('update_ticket', { ticketId: t.id, folderId: null })).error).toBe(false)
    expect(folderOfTicket(t.id)).toBeNull()
  })
})

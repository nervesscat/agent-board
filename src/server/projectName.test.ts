import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-project-name-'))
process.env.DATA_DIR = tmp

let handle: (input: { request: Request; actor: string }) => Promise<Response>
beforeAll(async () => {
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  handle = guard(({ request, actor }: { request: Request; actor: string }) => api.handle(request, actor))
})

const send = (method: string, pathname: string, body?: unknown) =>
  handle({
    request: new Request(`http://localhost${pathname}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    actor: 'enrique',
  })

describe('a project name', () => {
  it('is trimmed on create and on rename, and a name of spaces only is refused as a stage name is', async () => {
    expect((await send('POST', '/api/projects', { name: '   ' })).status).toBe(400)
    const created = await send('POST', '/api/projects', { name: '  Spaced name  ' })
    expect(created.status).toBe(201)
    const project = (await created.json()) as { id: number; name: string }
    expect(project.name).toBe('Spaced name')

    expect((await send('PATCH', `/api/projects/${project.id}`, { name: ' ' })).status).toBe(400)
    const renamed = await send('PATCH', `/api/projects/${project.id}`, { name: '  Renamed  ' })
    expect(renamed.status).toBe(200)
    expect(((await renamed.json()) as { name: string }).name).toBe('Renamed')

    // A repo request that would make a project of spaces is refused before it makes one.
    const { projects } = { projects: await import('./projects') }
    expect(
      (await send('POST', '/api/repos', { projectName: '   ', repoPath: path.join(tmp, 'no-such-checkout') }))
        .status,
    ).toBe(400)
    expect(projects.listProjects().some((p) => p.name.trim() === '')).toBe(false)

    // The stage name check the project name follows.
    expect(
      (await send('POST', `/api/projects/${project.id}/stages`, { name: '   ', kind: 'active' })).status,
    ).toBe(400)
  })
})

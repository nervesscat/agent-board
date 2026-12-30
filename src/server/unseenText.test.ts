import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The routes and their database: a throwaway one, set before they are imported.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-test-'))
process.env.BOARD_ENV = 'test'
const { api: routes } = await import('./api')
const { api: guard } = await import('./http')
const { db, schema } = await import('#/db')

const serve = guard(async ({ request }: { request: Request }) => routes.handle(request, 'enrique'))
/** A write of the human's page, which says what it showed as saved. */
async function write(method: string, url: string, body: unknown) {
  const request = new Request(`http://127.0.0.1:47100${url}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-actor': 'human:enrique' },
    body: JSON.stringify(body),
  })
  const answer = await serve({ request })
  return { status: answer.status, said: (await answer.json()) as Record<string, unknown> }
}

let project = 0
beforeAll(() => {
  project = db.insert(schema.projects).values({ name: 'Two writers', kinds: [] }).returning().get().id
})

describe('a text its writer has not seen is not put in the place of', () => {
  it('a ticket’s instructions', async () => {
    const made = await write('POST', `/api/projects/${project}/tickets`, { title: 'One', body: 'First.' })
    const url = `/api/tickets/${made.said.id as number}`
    // Another writer, who sends no word of what it saw (an agent): written as before.
    expect((await write('PATCH', url, { body: 'Second.' })).status).toBe(200)
    const refused = await write('PATCH', url, { body: 'Mine.', bodyWas: 'First.' })
    expect(refused).toMatchObject({ status: 409, said: { code: 'changed-meanwhile' } })
    // A change of anything else is not held up by an older text.
    expect((await write('PATCH', url, { title: 'Two', bodyWas: 'First.' })).status).toBe(200)
    expect((await write('PATCH', url, { body: 'Mine.', bodyWas: 'Second.' })).said.body).toBe('Mine.')
  })

  it('the project’s instructions, a note, and the report’s prompt and template', async () => {
    const url = `/api/projects/${project}`
    await write('PUT', `${url}/instructions`, { instructions: 'Theirs.' })
    expect(await write('PATCH', url, { instructions: 'Mine.', instructionsWas: '' })).toMatchObject({
      status: 409,
      said: { code: 'changed-meanwhile' },
    })
    expect((await write('PATCH', url, { instructions: 'Mine.', instructionsWas: 'Theirs.' })).status).toBe(
      200,
    )

    const note = await write('POST', `${url}/notes`, { label: 'Release', body: 'On Tuesdays' })
    const noteUrl = `${url}/notes/${note.said.id as number}`
    await write('PATCH', noteUrl, { body: 'On Wednesdays' })
    const was = { label: 'Release', body: 'On Tuesdays' }
    expect((await write('PATCH', noteUrl, { label: 'Release', body: 'Mine', was })).status).toBe(409)
    expect((await write('PATCH', noteUrl, { pinned: true })).status).toBe(200)

    const report = `${url}/report-settings`
    await write('PATCH', report, { prompt: 'Theirs', template: '## Theirs' })
    expect((await write('PATCH', report, { prompt: 'Mine', promptWas: '' })).status).toBe(409)
    expect((await write('PATCH', report, { template: '## Mine', templateWas: '## Old' })).status).toBe(409)
    expect((await write('PATCH', report, { prompt: 'Mine', promptWas: 'Theirs' })).said.prompt).toBe('Mine')
    // A field the board does not take is still refused.
    expect((await write('PATCH', report, { dueTime: '18:00' })).status).toBe(400)
  })
})

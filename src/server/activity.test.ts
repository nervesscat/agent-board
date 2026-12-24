import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-activity-'))
process.env.DATA_DIR = tmp

// Egypt's clocks went forward at midnight on Friday 24 April 2026: 00:00 did not exist that day.
const zone = process.env.TZ
let dbm: typeof import('#/db')
let activity: typeof import('./activity')
beforeAll(async () => {
  process.env.TZ = 'Africa/Cairo'
  dbm = await import('#/db')
  activity = await import('./activity')
})
afterAll(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

describe('a day of activity', () => {
  it('runs from its local midnight to the next local midnight, where the clocks went forward at midnight', () => {
    expect(activity.dayBounds('2026-04-24')).toEqual({
      from: new Date('2026-04-24T00:00:00').toISOString(),
      to: new Date('2026-04-25T00:00:00').toISOString(),
    })
  })

  it('lists an action at 00:30 on the next day once, on that day alone', () => {
    const { db, schema } = dbm
    const projectId = db.insert(schema.projects).values({ name: 'dst day border' }).returning().get().id
    db.insert(schema.activity)
      .values({
        projectId,
        actor: 'enrique',
        kind: 'ticket',
        text: 'moved a ticket',
        createdAt: new Date('2026-04-25T00:30:00').toISOString(),
      })
      .run()
    expect(activity.listActivity('2026-04-24', projectId)).toEqual([])
    expect(activity.listActivity('2026-04-25', projectId).map((a) => a.text)).toEqual(['moved a ticket'])
  })
})

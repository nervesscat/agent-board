import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { itemKey, type WhyKey } from '#/lib/cleanupCards'
import type { DeleteResult } from './cleanupActions'

/**
 * The rows of the Cleanup page whose delete stopped, each with its last answer: why, and the commands that
 * bring back what went before it stopped. Kept until the row goes, past the job that ran it (a finished job
 * is dropped after minutes, and none outlives the board), so that a half-deleted row never reads as one
 * nobody touched.
 */
type Stops = Record<string, DeleteResult>

const settingOf = (projectId: number) => `cleanup-stops:${projectId}`

function read(projectId: number): Stops {
  const row = db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, settingOf(projectId)))
    .get()
  return (row?.value as Stops | undefined) ?? {}
}

/** What the report says by itself, as things are now: such a refusal kept would outlive its reason. */
const REPORTED = new Set<WhyKey>([
  'off',
  'reopened',
  'base',
  'baseOf',
  'mainBranch',
  'mainCheckout',
  'checkout',
  'inUse',
  'clone',
  'unsure',
  'unread',
  'boardHere',
  'locked',
  'busy',
  'holds',
  'otherBranch',
])

/** Each command once, in the order they work in: a worktree, a push and a PR need their branch back first. */
function inOrder(commands: string[]) {
  const steps = [/^git (-C .+ )?branch /, /^git (-C .+ )?worktree /, /^git (-C .+ )?push /]
  const step = (c: string) => {
    const i = steps.findIndex((s) => s.test(c))
    return i < 0 ? steps.length : i
  }
  return [...new Set(commands)].sort((a, b) => step(a) - step(b))
}

/** The stopped rows of these tickets. */
export const stopsOf = (projectId: number, ticketIds: Set<number>): DeleteResult[] =>
  Object.values(read(projectId)).filter((r) => ticketIds.has(r.ticketId))

/**
 * A row's new answer, with the commands of its earlier tries kept in it: what a first try took is still to be
 * brought back after the second one ends it.
 */
export function noteAnswer(projectId: number, answer: DeleteResult): DeleteResult {
  const stops = read(projectId)
  const key = itemKey(answer)
  const before = stops[key]
  const result = before ? { ...answer, restore: inOrder([...before.restore, ...answer.restore]) } : answer
  if (result.outcome === 'refused' && result.why && REPORTED.has(result.why.key)) return result
  if (result.ok && !before) return result
  if (result.ok) delete stops[key]
  else stops[key] = result
  const row = eq(schema.settings.key, settingOf(projectId))
  if (!Object.keys(stops).length) db.delete(schema.settings).where(row).run()
  else
    db.insert(schema.settings)
      .values({ key: settingOf(projectId), value: stops })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: stops } })
      .run()
  return result
}

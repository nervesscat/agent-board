import { and, eq, inArray, or, type SQL } from 'drizzle-orm'

import { db, schema } from '#/db'

type Executor = Pick<typeof db, 'select' | 'delete'>

/**
 * Removes the replies under these tickets' posts and the comments under these review results. A comment has no foreign
 * key to its parent (its parent_type says which table it is under), so deleting the tickets or the project does not
 * cascade to them: their text would stay readable and their files stay attached. A ticket's thread is its posts, which
 * do cascade. The tickets and review results are given as conditions on their tables, not as id lists: a project can
 * have more posts than SQLite takes as variables in one statement.
 */
export function deleteThreadsOf(executor: Executor, tickets: SQL, reviews?: SQL) {
  const ticketIds = executor.select({ id: schema.tickets.id }).from(schema.tickets).where(tickets)
  const posts = executor
    .select({ id: schema.updates.id })
    .from(schema.updates)
    .where(inArray(schema.updates.ticketId, ticketIds))
  const under = [and(eq(schema.comments.parentType, 'update'), inArray(schema.comments.parentId, posts))]
  if (reviews) {
    const reviewIds = executor
      .select({ id: schema.reviewResults.id })
      .from(schema.reviewResults)
      .where(reviews)
    under.push(and(eq(schema.comments.parentType, 'review'), inArray(schema.comments.parentId, reviewIds)))
  }
  executor
    .delete(schema.comments)
    .where(or(...under))
    .run()
}

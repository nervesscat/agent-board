import { and, eq, inArray, or } from 'drizzle-orm'

import { db, schema } from '#/db'

type Executor = Pick<typeof db, 'select' | 'delete'>

/**
 * Removes the replies under these tickets' posts and the comments under these review results. A comment has no foreign
 * key to its parent (its parent_type says which table it is under), so deleting the tickets or the project does not
 * cascade to them: their text would stay readable and their files stay attached. A ticket's thread is its posts, which
 * do cascade.
 */
export function deleteThreadsOf(executor: Executor, tickets: number[], reviews: number[] = []) {
  const posts = executor
    .select({ id: schema.updates.id })
    .from(schema.updates)
    .where(inArray(schema.updates.ticketId, tickets))
    .all()
    .map((p) => p.id)
  executor
    .delete(schema.comments)
    .where(
      or(
        and(eq(schema.comments.parentType, 'update'), inArray(schema.comments.parentId, posts)),
        and(eq(schema.comments.parentType, 'review'), inArray(schema.comments.parentId, reviews)),
      ),
    )
    .run()
}

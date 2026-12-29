import { eq } from 'drizzle-orm'

import { db, schema } from '#/db'
import { DEFAULT_LOOK, type BoardLook } from '#/db/defaultLook'

/**
 * The look this board starts in, for a browser that picked none (src/db/defaultLook.ts decides it). A value that
 * is neither (a hand edit) reads as the plain look: a board somebody uses is never restyled by accident.
 */
export function boardLook(): BoardLook {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, DEFAULT_LOOK)).get()
  return row?.value === 'toy' ? 'toy' : 'plain'
}

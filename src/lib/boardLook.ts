import { createIsomorphicFn } from '@tanstack/react-start'

import type { BoardLook } from '#/db/defaultLook'
import { boardLook } from '#/server/boardLook'
import { pageBoardLook } from './look'

/**
 * The look the board starts in, as the page is drawn. On the server: the board's stored answer. In the browser:
 * the one the server wrote on <html>, so hydration matches it.
 */
export const initialBoardLook = createIsomorphicFn()
  .server((): BoardLook => boardLook())
  .client((): BoardLook => pageBoardLook())

import { config, servedEntrance } from './config'

/**
 * The address a board text names, as agents reach the board. A string is not one: only `addressFor` makes it, so a
 * text cannot carry the local board by accident (a plain `config.boardUrl` is refused where one is asked).
 */
export type BoardAddress = string & { readonly __boardAddress: true }

/**
 * The address agents reach the board at: its tailnet origin when `tailnet` is asked and an entrance is served,
 * else its own. This is the one place the choice is made: every text, endpoint, install and launch takes the
 * address from here, and only the served entrance is ever returned, never an address from a request.
 */
export const addressFor = (tailnet: boolean | undefined): BoardAddress =>
  ((tailnet && servedEntrance()?.origin) || config.boardUrl) as BoardAddress

/** The tailnet origin the board serves, or null when it serves none (the switch on Connect shows only then). */
export const servedAddress = (): string | null => servedEntrance()?.origin ?? null

/**
 * An address a board text already names, as text: a copy on this machine whose address is kept as it is, or a
 * fixture. It is not a way to get a fresh address (that is `addressFor`); it only marks the text as one.
 */
export const asBoardAddress = (named: string): BoardAddress => named as BoardAddress

import { Transform } from 'node:stream'

import { withoutTerminalCodes } from '#/lib/terminalCodes'

/** The lines of a log as a terminal would leave them: no codes, a progress line as it read last. */
export const logLines = (text: string) =>
  withoutTerminalCodes(text)
    .split(/\r?\n/)
    .map((line) => line.slice(line.lastIndexOf('\r', line.length - 2) + 1).trimEnd())
    .filter((line) => line.trim())

/** A code that has begun and not ended, at the end of a chunk: it may go on in the next one. */
// eslint-disable-next-line no-control-regex
const BEGUN = /\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b]*\u001b?)?$/
/** How far back such a code may have begun. */
const LONGEST = 1024

/** Takes the codes out of a log on its way, whatever its size: a chunk without any passes as it is. */
export function withoutCodes() {
  let held: Buffer = Buffer.alloc(0)
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      const bytes = held.length ? Buffer.concat([held, chunk]) : chunk
      held = Buffer.alloc(0)
      if (!bytes.includes(0x1b)) return done(null, bytes)
      const from = Math.max(0, bytes.length - LONGEST)
      const begun = bytes.subarray(from).toString('latin1').search(BEGUN)
      if (begun >= 0) held = bytes.subarray(from + begun)
      // One letter a byte, so that what is no code comes out as the bytes it was.
      const text = bytes.subarray(0, bytes.length - held.length).toString('latin1')
      done(null, Buffer.from(withoutTerminalCodes(text), 'latin1'))
    },
    flush(done) {
      done(null, held)
    },
  })
}

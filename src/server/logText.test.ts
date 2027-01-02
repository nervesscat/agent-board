import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { describe, expect, it } from 'vitest'

import { logLines, withoutCodes } from './logText'

const ESC = '\u001b'
const COLOURED = `${ESC}[33m[WARN] ${ESC}[0mcafé ${ESC}[38;5;246m╭─${ESC}[0m ${ESC}]8;;https://example.com${ESC}\\link${ESC}]8;;${ESC}\\ [33m stays\n`
const PLAIN = '[WARN] café ╭─ link [33m stays\n'

describe('logLines', () => {
  it('leaves the words of a coloured log, without empty lines', () => {
    expect(logLines(`${COLOURED}\n${ESC}[2K\nlast`)).toEqual([PLAIN.trimEnd(), 'last'])
  })

  it('reads a progress line as it was last written', () => {
    expect(logLines('10%\r50%\r100%\ndone\r\nnow 20%\r')).toEqual(['100%', 'done', 'now 20%'])
  })
})

describe('withoutCodes', () => {
  const read = (chunks: Buffer[]) => buffer(Readable.from(chunks).pipe(withoutCodes()))

  it('takes the codes out wherever a chunk ends, in the middle of a code or a letter too', async () => {
    const bytes = Buffer.from(COLOURED.repeat(2))
    for (let at = 1; at < bytes.length; at++)
      expect((await read([bytes.subarray(0, at), bytes.subarray(at)])).toString('utf8')).toBe(PLAIN.repeat(2))
  })

  it('passes what is no code as the bytes it was, an unfinished code at the end too', async () => {
    const bytes = Buffer.from([0, 0xff, 0x9b, 0x0a, 0x1b, 0x5b, 0x33])
    expect(await read([bytes])).toEqual(bytes)
  })
})

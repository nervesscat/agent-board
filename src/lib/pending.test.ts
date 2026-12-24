import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'

const key = ['ticket', '1']
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A board that holds a value, and a page that drew it. A read takes 30 ms and answers what the board held as it began. */
async function page() {
  const board = { value: 'old' }
  const qc = new QueryClient()
  const observer = new QueryObserver(qc, {
    queryKey: key,
    queryFn: async () => {
      const read = board.value
      await wait(30)
      return read
    },
  })
  const leave = observer.subscribe(() => {})
  await wait(50)
  return {
    board,
    qc,
    leave,
    read: () => qc.invalidateQueries({ queryKey: key }).then(() => qc.getQueryData(key)),
  }
}

// usePending draws a change until its mutation settles, which is once the read its onSuccess returns has.
describe('the read a change waits for', () => {
  let leave = () => {}
  afterEach(() => leave())

  it('holds the change, also when a read of before it was on its way', async () => {
    const p = await page()
    leave = p.leave
    void p.read()
    await wait(10)
    p.board.value = 'new'
    expect(await p.read()).toBe('new')
  })

  it('started over by a second change, ends for the first one too only with both', async () => {
    const p = await page()
    leave = p.leave
    p.board.value = 'first'
    const first = p.read()
    await wait(10)
    p.board.value = 'second'
    const second = p.read()
    expect(await first).toBe('second')
    expect(await second).toBe('second')
  })
})

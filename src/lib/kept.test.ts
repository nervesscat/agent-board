import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError, patch } from './api'
import { readThrough } from './kept'

/** What the browser says of the last read: the bytes it brought, 0 for one from its own cache, and when it began. */
class Timing {
  constructor(
    public transferSize: number,
    public startTime = performance.now(),
  ) {}
}

const url = '/api/tickets/1'
const queryKey = ['ticket', '1', false]
let answers: { cache?: RequestCache; status?: number; body: unknown; bytes: number }[]
let asked: (RequestCache | undefined)[]

beforeEach(() => {
  asked = []
  let bytes = 0
  vi.stubGlobal('location', { href: 'http://localhost/' })
  vi.stubGlobal('PerformanceResourceTiming', Timing)
  vi.stubGlobal('performance', { now: () => 0, getEntriesByName: () => [new Timing(bytes)] })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    asked.push(init.cache)
    const answer = answers.shift()!
    bytes = answer.bytes
    return Response.json(answer.body, { status: answer.status ?? 200 })
  })
})
afterEach(() => vi.unstubAllGlobals())

const read = (client: QueryClient) => client.fetchQuery({ queryKey, queryFn: readThrough(url), retry: false })

describe("a page's first read", () => {
  it('shows what the browser kept, and asks for it again', async () => {
    const client = new QueryClient()
    const again = vi.spyOn(client, 'invalidateQueries')
    answers = [{ body: { title: 'kept' }, bytes: 0 }]
    expect(await read(client)).toEqual({ title: 'kept' })
    expect(asked).toEqual(['force-cache'])
    await vi.waitFor(() => expect(again).toHaveBeenCalledWith({ queryKey, exact: true }))
  })
  it('is not asked for twice when it came over the network', async () => {
    const client = new QueryClient()
    const again = vi.spyOn(client, 'invalidateQueries')
    answers = [{ body: { title: 'new' }, bytes: 900 }]
    expect(await read(client)).toEqual({ title: 'new' })
    await new Promise((r) => setTimeout(r, 20))
    expect(again).not.toHaveBeenCalled()
  })
  it('is asked for again when the browser wrote down only an earlier one', async () => {
    const client = new QueryClient()
    const again = vi.spyOn(client, 'invalidateQueries')
    // Its list of reads is full: the last entry is the first visit's, which came over the network.
    const earlier = new Timing(900, 0)
    vi.stubGlobal('performance', { now: () => 60_000, getEntriesByName: () => [earlier] })
    answers = [{ body: { title: 'kept' }, bytes: 0 }]
    expect(await read(client)).toEqual({ title: 'kept' })
    await vi.waitFor(() => expect(again).toHaveBeenCalledWith({ queryKey, exact: true }))
  })
  it('asks the board from then on', async () => {
    const client = new QueryClient()
    client.setQueryData(queryKey, { title: 'here' })
    answers = [{ body: { title: 'newer' }, bytes: 300 }]
    expect(await read(client)).toEqual({ title: 'newer' })
    expect(asked).toEqual([undefined])
  })
  it('does not trust an error the browser kept', async () => {
    const client = new QueryClient()
    answers = [
      { body: { error: 'ticket not found' }, status: 404, bytes: 0 },
      { body: { title: 'made since' }, bytes: 300 },
    ]
    expect(await read(client)).toEqual({ title: 'made since' })
    answers = [{ body: { error: 'ticket not found' }, status: 404, bytes: 300 }]
    client.clear()
    await expect(read(client)).rejects.toBeInstanceOf(ApiError)
  })
})

it('takes what is gone off the page, and does not show it again', async () => {
  const [client, key] = [new QueryClient(), ['ticket', '2', false]]
  const lost = { status: 404, body: { error: 'ticket not found' }, bytes: 40 }
  answers = [{ body: { title: 'Kept' }, bytes: 0 }, lost, lost]
  const page = new QueryObserver(client, {
    queryKey: key,
    queryFn: readThrough('/api/tickets/2'),
    retry: false,
  })
  const seen: unknown[] = []
  const leave = page.subscribe((r) => seen.push(r.data))
  await vi.waitFor(() => expect(page.getCurrentResult().isError && answers.length === 0).toBe(true))
  expect(seen).toContainEqual({ title: 'Kept' })
  expect(page.getCurrentResult()).toMatchObject({ data: undefined, error: { status: 404 } })
  expect(asked).toEqual(['force-cache', undefined, undefined])
  leave()
})

// Last: what was saved stays so for as long as the page, here this file.
it('asks the board, not the browser, once something was saved from this page', async () => {
  answers = [
    { body: { ok: true }, bytes: 20 },
    { body: { title: 'As saved' }, bytes: 300 },
  ]
  await patch('/api/tickets/1', { title: 'As saved' })
  expect(await read(new QueryClient())).toEqual({ title: 'As saved' })
  expect(asked).toEqual([undefined, undefined])
})

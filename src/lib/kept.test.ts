import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from './api'
import { readThrough } from './kept'

/** What the browser says of the last read: the bytes it brought, 0 for one from its own cache. */
class Timing {
  constructor(public transferSize: number) {}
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

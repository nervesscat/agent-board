import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, NoAnswerError, get, isMissing } from './api'

const answering = (answer: () => Promise<Response>) => vi.stubGlobal('fetch', vi.fn(answer))

const failure = (url: string) =>
  get(url).then(
    () => undefined,
    (error: unknown) => error,
  )

describe('a request to the board', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('that gets no answer says so in words of its own, not the browser’s', async () => {
    answering(() => Promise.reject(new TypeError('Failed to fetch')))
    const error = await failure('/api/me')
    expect(error).toBeInstanceOf(NoAnswerError)
    expect((error as Error).message).toBe('CrossBoard does not answer')
  })

  it('that only the server in front of the board answers got no answer', async () => {
    answering(async () => new Response('<h1>502 Bad Gateway</h1>', { status: 502 }))
    expect(await failure('/api/me')).toBeInstanceOf(NoAnswerError)
  })

  it('that the board refuses keeps the board’s words, also when the board could not reach GitHub', async () => {
    answering(async () => Response.json({ error: 'gh is not signed in' }, { status: 502 }))
    const error = await failure('/api/projects/1/prs')
    expect(error).toBeInstanceOf(ApiError)
    expect((error as Error).message).toBe('gh is not signed in')
  })

  it('for what the board does not have is told from every other refusal', async () => {
    answering(async () => Response.json({ error: 'ticket not found' }, { status: 404 }))
    expect(isMissing(await failure('/api/tickets/9'))).toBe(true)
    answering(async () => Response.json({ error: 'id must be a positive integer' }, { status: 400 }))
    expect(isMissing(await failure('/api/tickets/abc'))).toBe(true)
    answering(async () => Response.json({ error: 'the board is busy' }, { status: 500 }))
    expect(isMissing(await failure('/api/tickets/9'))).toBe(false)
  })
})

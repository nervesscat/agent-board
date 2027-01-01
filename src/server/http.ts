import { z } from 'zod'

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Tells the UI which refusal it is, when it can offer a way past it. */
    public code?: string,
    /** A text over its limit, so that the UI can say it in the reader's words: how long it is, and the most it may be. */
    public tooLong?: { length: number; max: number },
  ) {
    super(message)
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`)

/** Said after a bad escape, which is most often a shell or tool that collapsed `\\` to `\`. */
const backslashHint = '; a backslash in a JSON string is written \\\\ (or \\u005c)'

/**
 * Parse and validate a JSON body; a bad body is a 400 with zod's message, which is safe to show. A
 * body that is not JSON says the parser's reason, so a caller whose client mangled the text (a shell
 * collapsing `\\` to `\`) sees where; it only echoes the caller's own body back to them.
 */
export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    // The parser's own words only: other messages quote the body, which may say "escape" itself.
    const hint = /^Bad (escaped character|Unicode escape)\b/.test(reason) ? backslashHint : ''
    throw new HttpError(400, `body must be JSON: ${reason}${hint}`)
  }
  const parsed = schema.safeParse(raw)
  if (!parsed.success)
    throw new HttpError(400, z.prettifyError(parsed.error), undefined, tooLongIn(raw, parsed.error.issues))
  return parsed.data
}

/** The first thing wrong with a body, when it is a text over its limit. */
function tooLongIn(body: unknown, [issue]: z.core.$ZodIssue[]) {
  if (issue?.code !== 'too_big' || issue.origin !== 'string') return undefined
  const text = issue.path.reduce<unknown>((at, key) => (at as Record<PropertyKey, unknown>)?.[key], body)
  return typeof text === 'string' ? { length: text.length, max: Number(issue.maximum) } : undefined
}

export function intParam(value: string, name = 'id'): number {
  const n = Number(value)
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${name} must be a positive integer`)
  return n
}

/** Wrap a handler so thrown HttpErrors become JSON and anything else is a logged 500. */
export function api<TCtx extends { request: Request }>(fn: (ctx: TCtx) => Promise<Response> | Response) {
  return async (ctx: TCtx): Promise<Response> => {
    try {
      return await fn(ctx)
    } catch (err) {
      if (err instanceof HttpError)
        return Response.json(
          {
            error: err.message,
            ...(err.code && { code: err.code }),
            ...(err.tooLong && { tooLong: err.tooLong }),
          },
          { status: err.status },
        )
      console.error(`${ctx.request.method} ${new URL(ctx.request.url).pathname} failed:`, err)
      return Response.json({ error: 'internal error, see the server log' }, { status: 500 })
    }
  }
}

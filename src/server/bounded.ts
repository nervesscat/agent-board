/**
 * At most `max` pieces of work at once, whoever asks: what comes over it waits its turn, first come first
 * served. For work that starts git or gh processes for each of many projects. Work given to a limit must
 * not wait on more work of the same limit: with every place taken, it would wait for ever.
 */
export function limit(max: number) {
  let running = 0
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>): Promise<T> => {
    // A place that comes free is handed to the first one waiting, so `running` stays as it is then.
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    else running++
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

export type Limit = ReturnType<typeof limit>

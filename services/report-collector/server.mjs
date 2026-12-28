// The collector's entry point (node services/report-collector/server.mjs, or the container's command): reads the
// environment, serves the collector on PORT, and sweeps the retention at start and then once an hour. The
// page token is never printed.
import http from 'node:http'
import { pathToFileURL } from 'node:url'

import { createCollector, readConfig } from './collector.mjs'

const HOUR = 60 * 60 * 1000

/** Starts the collector and returns the server and a stop function (the tests and the container use it). */
export function start(env = process.env) {
  const config = readConfig(env)
  const collector = createCollector({
    dataDir: config.dataDir,
    pageToken: config.pageToken,
    retentionDays: config.retentionDays,
    maxBytes: config.maxBytes,
  })
  collector.sweep()
  const timer = setInterval(() => collector.sweep(), HOUR)
  const server = http.createServer(collector.handle)
  // Requests are short: a stalled client does not hold the process (headers within 10 s, a request within 30 s).
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.listen(config.port, '0.0.0.0')
  return {
    server,
    stop() {
      clearInterval(timer)
      server.close()
      collector.close()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { server } = start()
    server.on('listening', () => console.log(`report collector listening on port ${server.address().port}`))
  } catch (err) {
    // The message never names the token.
    console.error(`report collector: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}

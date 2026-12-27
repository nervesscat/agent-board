// The process that started this script, as it was when the script began.
const parent = process.ppid

/**
 * Runs `child`, the server a script keeps in the foreground, to its end and exits with it; a stop of the script
 * stops the server too, as SIGTERM, which Vite closes on.
 *
 * `event` is the script's name in package.json. pnpm runs a script through a shell, and a stop of pnpm ends that
 * shell alone, so under pnpm the shell's end is the stop. A script started without pnpm outlives the shell it was
 * started from, and so does pnpm itself: neither is a stop.
 */
export function endWith(child, event) {
  const end = () => child.kill('SIGTERM')
  process.on('SIGTERM', end)
  process.on('SIGHUP', end)
  // A terminal sends Ctrl+C to the server as well: it gets the time to end by itself before it is told again.
  process.on('SIGINT', () => setTimeout(end, 3000))
  if (process.env.npm_lifecycle_event === event)
    setInterval(() => {
      if (process.ppid !== parent) end()
    }, 500)
  child.on('exit', (code) => process.exit(code ?? 0))
}

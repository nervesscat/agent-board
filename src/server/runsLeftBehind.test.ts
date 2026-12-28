import { type ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { endRunsLeftBehind, endRunsWhenViteEnds, processStart } from './runsLeftBehind'

describe('runs the board left behind', () => {
  let dir: string
  const children: ChildProcess[] = []

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runs-left-behind-'))
  })

  afterEach(() => {
    for (const child of children.splice(0))
      if (child.signalCode === null && child.exitCode === null) child.kill('SIGKILL')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A job as the board starts it: its own process group, and its start time as the board saves it. */
  function startedJob() {
    const child = spawn('sleep', ['1000'], { detached: true, stdio: 'ignore' })
    child.unref()
    children.push(child)
    return { child, pid: child.pid!, pidStart: processStart(child.pid!) }
  }

  /** previews.json with these entries, as the board writes it. */
  function savedRuns(entries: object[]) {
    const file = path.join(dir, 'previews.json')
    fs.writeFileSync(file, JSON.stringify(entries))
    return file
  }

  const entry = (pid: number, pidStart: string | null, status = 'running') => ({ status, pid, pidStart })

  it('ends a run whose pid still has the start time it was saved with', async () => {
    const job = startedJob()
    expect(job.pidStart).toEqual(expect.any(String))
    endRunsLeftBehind(savedRuns([entry(job.pid, job.pidStart)]))
    await vi.waitFor(() => expect(job.child.signalCode).toBe('SIGKILL'), { timeout: 5_000 })
  })

  it('does not end a pid that now belongs to another program', async () => {
    const job = startedJob()
    endRunsLeftBehind(savedRuns([entry(job.pid, '1')]))
    await new Promise((r) => setTimeout(r, 200))
    expect(job.child.signalCode).toBeNull()
    expect(processStart(job.pid)).toBe(job.pidStart)
  })

  it('does not end a run that is not active, nor a pid of 0 (the whole group of this process)', async () => {
    const job = startedJob()
    endRunsLeftBehind(savedRuns([entry(job.pid, job.pidStart, 'stopped'), entry(0, job.pidStart)]))
    await new Promise((r) => setTimeout(r, 200))
    expect(job.child.signalCode).toBeNull()
  })

  it('ends the runs of its file when the process gets SIGTERM, and raises it when nothing else listens', async () => {
    const job = startedJob()
    const file = savedRuns([entry(job.pid, job.pidStart)])
    const proc = new EventEmitter()
    const raise = vi.fn()
    endRunsWhenViteEnds(() => file, proc, raise)

    proc.emit('SIGTERM')

    await vi.waitFor(() => expect(job.child.signalCode).toBe('SIGKILL'), { timeout: 5_000 })
    expect(raise).toHaveBeenCalledWith('SIGTERM')
  })

  it('leaves the signal to the listeners that handle it, and ends the runs on exit too', async () => {
    const job = startedJob()
    const file = savedRuns([entry(job.pid, job.pidStart)])
    const proc = new EventEmitter()
    const raise = vi.fn()
    const handled = vi.fn()
    proc.on('SIGINT', handled)
    endRunsWhenViteEnds(() => file, proc, raise)
    endRunsWhenViteEnds(() => file, proc, raise)
    expect(proc.listenerCount('SIGINT')).toBe(2)

    proc.emit('SIGINT')

    expect(handled).toHaveBeenCalledOnce()
    expect(raise).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(job.child.signalCode).toBe('SIGKILL'), { timeout: 5_000 })

    const later = startedJob()
    fs.writeFileSync(file, JSON.stringify([entry(later.pid, later.pidStart)]))
    proc.emit('exit', 0)
    await vi.waitFor(() => expect(later.child.signalCode).toBe('SIGKILL'), { timeout: 5_000 })
  })
})

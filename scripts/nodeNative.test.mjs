import { describe, expect, it } from 'vitest'

import { DRIVER_PROBE, missingGlibcVersion, nativeProblemMessage, nodeNativeProblem } from './nodeNative.mjs'

describe('the driver preflight of the board (nodeNative.mjs)', () => {
  it('reads the glibc version the loader says is missing, in both quote styles, and nothing else', () => {
    expect(
      missingGlibcVersion(
        "/lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.34' not found (required by x.node)",
      ),
    ).toBe('2.34')
    expect(missingGlibcVersion('version ‘GLIBC_2.29’ not found')).toBe('2.29')
    expect(missingGlibcVersion("version `GLIBCXX_3.4.29' not found")).toBeNull()
    expect(missingGlibcVersion("Error: Cannot find module 'better-sqlite3'")).toBeNull()
    expect(missingGlibcVersion('')).toBeNull()
  })

  it('says in plain words what is needed, what this system has, and what to do, with the command that builds the driver here', () => {
    const message = nativeProblemMessage({
      stderr: "version `GLIBC_2.34' not found",
      nodeVersion: 'v26.7.0',
      systemGlibc: '2.31',
    })
    expect(message).toContain('needs a newer glibc than 2.34')
    expect(message).toContain('this system has glibc 2.31')
    expect(message).toContain('Ubuntu 22.04')
    expect(message).toContain('npm_config_build_from_source=true pnpm rebuild better-sqlite3')
  })

  it('leaves every other failure to the board own start, with no message of its own', () => {
    expect(
      nativeProblemMessage({ stderr: 'Error: no such file', nodeVersion: 'v26.7.0', systemGlibc: '2.31' }),
    ).toBeNull()
  })
})

describe('the probe that the preflight runs (nodeNativeProblem)', () => {
  it('opens a database, since that is where the addon loads', () => {
    expect(DRIVER_PROBE).toContain("new (require('better-sqlite3'))")
  })

  it.skipIf(process.platform !== 'linux')(
    'reports a driver whose addon fails to load with the glibc message, in plain words',
    () => {
      const message = nodeNativeProblem(process.cwd(), 'throw new Error("version `GLIBC_2.99\' not found")')
      expect(message).toContain('needs a newer glibc than 2.99')
    },
  )

  it.skipIf(process.platform !== 'linux')('passes a driver that loads', () => {
    expect(nodeNativeProblem(process.cwd(), '0')).toBeNull()
  })
})

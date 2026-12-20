import { describe, expect, it } from 'vitest'

import { normalizeE2eArgs } from './test-e2e.mjs'

describe('test:e2e arguments', () => {
  it('drops the -- pnpm forwards before files', () => {
    expect(normalizeE2eArgs(['--', 'e2e/phone.spec.ts'])).toEqual(['e2e/phone.spec.ts'])
  })

  it('drops several leading -- and keeps every other argument in order', () => {
    expect(normalizeE2eArgs(['--', '--', 'e2e/phone.spec.ts', '--workers=1'])).toEqual([
      'e2e/phone.spec.ts',
      '--workers=1',
    ])
  })

  it('leaves options alone when there is no --', () => {
    expect(normalizeE2eArgs(['--project=quarantine', '--pass-with-no-tests'])).toEqual([
      '--project=quarantine',
      '--pass-with-no-tests',
    ])
  })

  it('drops a -- in front of options too', () => {
    expect(normalizeE2eArgs(['--', '--project=quarantine'])).toEqual(['--project=quarantine'])
  })
})

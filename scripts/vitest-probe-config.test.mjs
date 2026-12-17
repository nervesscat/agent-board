import { describe, expect, it } from 'vitest'

import probeConfig from '../vitest.probe.config.ts'

describe('the probe vitest config', () => {
  it('leaves console output visible', () => {
    expect(probeConfig.test?.disableConsoleIntercept).toBe(true)
    expect(probeConfig.test?.silent).toBe(false)
    expect(probeConfig.test?.reporters).toEqual(['verbose'])
  })
})

import { describe, expect, it } from 'vitest'

import { runReportDurationLabel } from './runReports'

describe('the label of a run report duration', () => {
  it('says a self-reported duration was self-estimated, the measured one was measured, the unknown one is plain', () => {
    expect(runReportDurationLabel('self')).toBe('Duration (self-reported)')
    expect(runReportDurationLabel('measured')).toBe('Duration (measured)')
    expect(runReportDurationLabel('unknown')).toBe('Duration')
  })
})

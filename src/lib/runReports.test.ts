import { describe, expect, it } from 'vitest'

import {
  RUN_REPORT_COUNTS,
  runKindOf,
  runNameSegment,
  runReportDurationLabel,
  runReportSectionLabel,
  sectionsForAgent,
} from './runReports'

describe('the label of a run report duration', () => {
  it('says a self-reported duration was self-estimated, the measured one was measured, the unknown one is plain', () => {
    expect(runReportDurationLabel('self')).toBe('Duration (self-reported)')
    expect(runReportDurationLabel('measured')).toBe('Duration (measured)')
    expect(runReportDurationLabel('unknown')).toBe('Duration')
  })
})

describe('the intent report: the fourth status and the likely push-backs', () => {
  it('counts asks, the three verdicts and cannot judge, so the counts can add up', () => {
    expect(RUN_REPORT_COUNTS.intent).toEqual([
      'asks',
      'doneAsAsked',
      'doneDifferently',
      'notDone',
      'cannotJudge',
    ])
  })

  it('carries the pushbacks section after asked and compared, with its own label', () => {
    expect(sectionsForAgent('intent').slice(-3)).toEqual(['asked', 'compared', 'pushbacks'])
    expect(runReportSectionLabel('pushbacks')).toBe('Likely push-backs: what the human may object to')
  })
})

describe('the kind of run a name stands for', () => {
  const known = new Set(['builder', 'hunt', 'runner', 'huntress'])

  it('takes the last segment of a sub-identity, lowercased, and an empty name as nothing', () => {
    expect(runNameSegment('orch/Hunt-1 ')).toBe('hunt-1')
    expect(runNameSegment('orch/hunt')).toBe('hunt')
    expect(runNameSegment('')).toBe('')
  })

  it('maps a default name to itself', () => {
    expect(runKindOf('builder', known)).toBe('builder')
    expect(runKindOf('runner', known)).toBe('runner')
  })

  it('maps a numbered worker or a worded hunt to hunt', () => {
    expect(runKindOf('hunt-1', known)).toBe('hunt')
    expect(runKindOf('hunt-security', known)).toBe('hunt')
  })

  it('maps a sub-identity to its last segment’s kind', () => {
    expect(runKindOf('orch/hunt', known)).toBe('hunt')
    expect(runKindOf('orch/hunt-2', known)).toBe('hunt')
  })

  it('maps a project agent named like a hunt to itself, not to hunt', () => {
    expect(runKindOf('huntress', known)).toBe('huntress')
    expect(runKindOf('huntress', new Set(['hunt']))).toBeNull()
  })

  it('keeps a known name with a number as itself, before the number is stripped', () => {
    expect(runKindOf('hunt-1', new Set(['hunt-1', 'hunt']))).toBe('hunt-1')
  })

  it('maps reviewer to hunt when the project has a hunt, and to itself when it has none', () => {
    expect(runKindOf('reviewer', known)).toBe('hunt')
    expect(runKindOf('reviewer', new Set(['reviewer']))).toBe('reviewer')
  })

  it('maps an empty or an unknown name to null', () => {
    expect(runKindOf('', known)).toBeNull()
    expect(runKindOf('orch/', known)).toBeNull()
    expect(runKindOf('widget', known)).toBeNull()
    expect(runKindOf('hunt-', known)).toBeNull()
  })
})

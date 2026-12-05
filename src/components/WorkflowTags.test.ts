import { describe, expect, it } from 'vitest'

import { offeredTagWorkflow } from './WorkflowTags'

describe('the tag map row of a workflow the project offers or does not', () => {
  // As the overview lists them: Content is kept listed, not offered, once the project has no software kind.
  const presets = [
    { id: 'standard', label: 'Standard', offered: true },
    { id: 'content', label: 'Content', offered: false },
    { id: 'custom-abc', label: 'Ours', offered: true },
  ]

  it('names an offered preset and an offered workflow of the project’s own', () => {
    expect(offeredTagWorkflow('standard', presets)?.label).toBe('Standard')
    expect(offeredTagWorkflow('custom-abc', presets)?.label).toBe('Ours')
  })

  it('names none for a preset the project no longer offers, nor for a workflow that is gone', () => {
    expect(offeredTagWorkflow('content', presets)).toBeNull()
    expect(offeredTagWorkflow('custom-gone', presets)).toBeNull()
  })
})

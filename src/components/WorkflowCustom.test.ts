import { describe, expect, it } from 'vitest'

import { copyChoices } from './WorkflowCustom'

describe('the workflows a copy may start from', () => {
  // As the overview lists them: Content is kept listed, not offered, once the project has no software kind.
  const presets = [
    { id: 'light', label: 'Light', offered: true },
    { id: 'standard', label: 'Standard', offered: true },
    { id: 'content', label: 'Content', offered: false },
  ]

  it('lists only the offered presets', () => {
    expect(copyChoices(presets)).toEqual([
      { id: 'light', label: 'Light' },
      { id: 'standard', label: 'Standard' },
    ])
  })

  it('lists every preset when the project offers them all', () => {
    expect(copyChoices(presets.map((p) => ({ ...p, offered: true })))).toHaveLength(3)
  })
})

import { describe, expect, it } from 'vitest'

import type { WorkflowOverview } from '#/lib/api'

import { workflowChoices } from './WorkflowSelect'

const nameOf = (_id: string, label: string) => label

/** An overview of a project with one kind that has no git side: its own preset only. */
const musicOverview = {
  active: 'music',
  presets: [{ id: 'music', label: 'Music', custom: null, pickable: true }],
} as unknown as WorkflowOverview

describe('the new-ticket workflow picker choices', () => {
  it('offers none while the overview is not loaded, so no software preset shows for a project without one', () => {
    expect(workflowChoices(undefined, nameOf)).toEqual([])
  })

  it('offers only the overview presets, in its order, for a project with no software kind', () => {
    expect(workflowChoices(musicOverview, nameOf).map((c) => c.id)).toEqual(['music'])
  })
})

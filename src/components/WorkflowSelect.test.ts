import { describe, expect, it } from 'vitest'

import type { WorkflowOverview } from '#/lib/api'

import { followedName, pickerChoices, pickOfValue, workflowChoices } from './WorkflowSelect'

const nameOf = (_id: string, label: string) => label

/** An overview of a project with one kind that has no git side: its own preset only. */
const musicOverview = {
  active: 'music',
  presets: [{ id: 'music', label: 'Music', custom: null, pickable: true, offered: true }],
} as unknown as WorkflowOverview

describe('the new-ticket workflow picker choices', () => {
  it('offers none while the overview is not loaded, so no software preset shows for a project without one', () => {
    expect(workflowChoices(undefined, nameOf)).toEqual([])
  })

  it('offers only the overview presets, in its order, for a project with no software kind', () => {
    expect(workflowChoices(musicOverview, nameOf).map((c) => c.id)).toEqual(['music'])
  })

  it('names no workflow the project follows until the overview has loaded, so no software preset is named', () => {
    expect(followedName(undefined, [])).toBe(null)
    expect(followedName(undefined, workflowChoices(musicOverview, nameOf))).toBe(null)
  })

  it('names the workflow the project follows, the music one for a project with no software kind', () => {
    expect(followedName(musicOverview, workflowChoices(musicOverview, nameOf))).toBe('Music')
  })
})

describe('the picker lists only what the project offers, and the ticket’s current pick', () => {
  // A music-only project's overview: its music preset, and a stored software custom it no longer offers.
  const lostOverview = {
    active: 'music',
    presets: [
      { id: 'music', label: 'Music', custom: null, pickable: true, offered: true },
      { id: 'custom-abc', label: 'Ours', custom: { base: 'standard' }, pickable: true, offered: false },
    ],
  } as unknown as WorkflowOverview

  it('lists only the music workflow for a music-only project, not the stored custom it no longer offers', () => {
    const choices = workflowChoices(lostOverview, nameOf)
    expect(pickerChoices(choices, null).map((c) => c.id)).toEqual(['music'])
  })

  it('keeps a stored custom it no longer offers when a ticket already has it as its pick', () => {
    const choices = workflowChoices(lostOverview, nameOf)
    expect(pickerChoices(choices, 'custom-abc').map((c) => c.id)).toEqual(['music', 'custom-abc'])
  })
})

describe('what a ticket’s own pick reads as', () => {
  const overview = {
    active: 'music',
    presets: [{ id: 'music', label: 'Music', custom: null, pickable: true, offered: true }],
  } as unknown as WorkflowOverview
  const choices = workflowChoices(overview, nameOf)
  const presetLabel = (id: string) => `label of ${id}`

  it('reports a preset the project no longer offers as not offered, not as deleted', () => {
    expect(pickOfValue('thorough', choices, true, presetLabel)).toEqual({
      kind: 'notOffered',
      label: 'label of thorough',
    })
  })

  it('reports Content, listed by the overview as not offered, as not offered rather than the ticket’s own (C6)', () => {
    // The overview lists a preset the project followed and no longer offers with offered false (Content, no software).
    const lost = {
      active: 'music',
      presets: [
        { id: 'music', label: 'Music', custom: null, pickable: true, offered: true },
        { id: 'content', label: 'Content', custom: null, pickable: true, offered: false },
      ],
    } as unknown as WorkflowOverview
    const lostChoices = workflowChoices(lost, nameOf)
    expect(pickOfValue('content', lostChoices, true, presetLabel)).toEqual({
      kind: 'notOffered',
      label: 'label of content',
    })
  })

  it('reports a stored custom the project no longer has as deleted', () => {
    expect(pickOfValue('custom-gone', choices, true, presetLabel)).toEqual({ kind: 'deleted' })
  })

  it('names a pick the project offers, and names none while the list has not loaded', () => {
    expect(pickOfValue('music', choices, true, presetLabel)).toEqual({ kind: 'own', label: 'Music' })
    expect(pickOfValue('thorough', choices, false, presetLabel)).toEqual({ kind: 'own', label: 'thorough' })
    expect(pickOfValue(null, choices, true, presetLabel)).toEqual({ kind: 'project' })
  })
})

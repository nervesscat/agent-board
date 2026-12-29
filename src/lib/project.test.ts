import { describe, expect, it } from 'vitest'

import { ALL_PROJECTS, projectChoice, type ChoiceInput } from './project'

const projects = [{ id: 3 }, { id: 7 }]

/** A page's choice input, as the page would have it, with the given overrides. */
function page(over: Partial<ChoiceInput> & { path?: string } = {}) {
  const { path, ...rest } = over
  return {
    pathname: path ?? '/',
    params: {},
    search: {},
    hydrated: true,
    remembered: null,
    projects,
    ...rest,
  } satisfies ChoiceInput
}

describe('projectChoice', () => {
  it("a project's own page is that project, whatever is remembered", () => {
    expect(
      projectChoice(page({ path: '/projects/7', params: { id: '7' }, remembered: ALL_PROJECTS })),
    ).toEqual({ kind: 'project', id: '7' })
  })

  it('the Settings project tab names the project in the address', () => {
    expect(
      projectChoice(
        page({ path: '/settings', search: { tab: 'project', project: 3 }, remembered: ALL_PROJECTS }),
      ),
    ).toEqual({ kind: 'project', id: '3' })
  })

  it('is pending until the page has hydrated', () => {
    expect(projectChoice(page({ hydrated: false, remembered: '7' }))).toEqual({ kind: 'pending' })
    expect(projectChoice(page({ hydrated: false, search: { project: 'all' } }))).toEqual({ kind: 'pending' })
  })

  it('Home with nothing in the address and a remembered choice is pending until the restore names it', () => {
    expect(projectChoice(page({ remembered: '7' }))).toEqual({ kind: 'pending' })
    expect(projectChoice(page({ remembered: ALL_PROJECTS }))).toEqual({ kind: 'pending' })
  })

  it('Home with nothing in the address and nothing remembered chose nothing yet', () => {
    expect(projectChoice(page())).toEqual({ kind: 'none' })
  })

  it('Home with All projects in the address is all', () => {
    expect(projectChoice(page({ search: { project: ALL_PROJECTS }, remembered: '3' }))).toEqual({
      kind: 'all',
    })
  })

  it('Home with an existing project in the address is that project', () => {
    expect(projectChoice(page({ search: { project: '7' }, remembered: '3' }))).toEqual({
      kind: 'project',
      id: '7',
    })
  })

  it('Home reads the id the address holds as a number, as the router keeps it (a numeric string is quoted there)', () => {
    expect(projectChoice(page({ search: { project: 7 }, remembered: '3' }))).toEqual({
      kind: 'project',
      id: '7',
    })
    expect(projectChoice(page({ search: { project: 9 } }))).toEqual({ kind: 'none' })
  })

  it('Home with a project in the address that is gone shows all projects', () => {
    expect(projectChoice(page({ search: { project: '99' } }))).toEqual({ kind: 'none' })
  })

  it('Home waits for the project list to validate the address', () => {
    expect(projectChoice(page({ search: { project: '7' }, projects: undefined }))).toEqual({
      kind: 'pending',
    })
  })

  it('a remembered project that is gone chooses nothing, so Home shows every project', () => {
    expect(projectChoice(page({ search: { project: '99' }, remembered: '99' }))).toEqual({ kind: 'none' })
    expect(projectChoice(page({ path: '/agents', remembered: '99' }))).toEqual({ kind: 'none' })
  })

  it('Connect an agent keeps the remembered project, and waits for the list to check it', () => {
    expect(projectChoice(page({ path: '/agents', remembered: '7' }))).toEqual({
      kind: 'project',
      id: '7',
    })
    expect(projectChoice(page({ path: '/agents', remembered: '7', projects: undefined }))).toEqual({
      kind: 'pending',
    })
    expect(projectChoice(page({ path: '/agents', remembered: ALL_PROJECTS }))).toEqual({ kind: 'all' })
    expect(projectChoice(page({ path: '/agents', remembered: null }))).toEqual({ kind: 'none' })
  })

  it('the Settings board tab keeps the remembered project too', () => {
    expect(projectChoice(page({ path: '/settings', search: { tab: 'board' }, remembered: '3' }))).toEqual({
      kind: 'project',
      id: '3',
    })
  })

  it('other pages are none', () => {
    expect(projectChoice(page({ path: '/daily', remembered: '7' }))).toEqual({ kind: 'none' })
  })

  it('several projects in the address are several, less the ones that are gone', () => {
    const at = (id: string, over: Partial<ChoiceInput> = {}) =>
      projectChoice(page({ path: `/projects/${id}/prs`, params: { id }, ...over }))
    expect(at('all')).toEqual({ kind: 'all' })
    expect(at('3,7')).toEqual({ kind: 'several', ids: [3, 7] })
    expect(at('3,99', { projects })).toEqual({ kind: 'project', id: '3' })
    expect(at('98,99')).toEqual({ kind: 'none' })
    // The list has not loaded: the address is taken at its word.
    expect(at('3,99', { projects: undefined })).toEqual({ kind: 'several', ids: [3, 99] })
  })

  it('Home and Connect an agent read several projects from the address and from what is remembered', () => {
    expect(projectChoice(page({ search: { project: '3,7' } }))).toEqual({ kind: 'several', ids: [3, 7] })
    expect(projectChoice(page({ search: { project: '3,99' } }))).toEqual({ kind: 'project', id: '3' })
    expect(projectChoice(page({ path: '/agents', remembered: '3,7' }))).toEqual({
      kind: 'several',
      ids: [3, 7],
    })
  })

  describe('a ticket, at its own project', () => {
    const ticket = (over: Partial<ChoiceInput> = {}) =>
      projectChoice(page({ path: '/projects/7/features/55', params: { id: '7', ticketId: '55' }, ...over }))

    it('keeps the several projects it was opened from', () => {
      expect(ticket({ remembered: ALL_PROJECTS })).toEqual({ kind: 'all' })
      expect(ticket({ remembered: '3,7' })).toEqual({ kind: 'several', ids: [3, 7] })
    })

    it('is its own project with one picked, with none, and with several it is not among', () => {
      const own = { kind: 'project', id: '7' }
      expect(ticket({ remembered: '3' })).toEqual(own)
      expect(ticket()).toEqual(own)
      expect(ticket({ remembered: '3,9', projects: [...projects, { id: 9 }] })).toEqual(own)
      // The server knows no choice: what it draws is the address's.
      expect(ticket({ remembered: ALL_PROJECTS, hydrated: false })).toEqual(own)
    })

    it('leaves another page of one project to that project', () => {
      expect(
        projectChoice(page({ path: '/projects/7/prs', params: { id: '7' }, remembered: ALL_PROJECTS })),
      ).toEqual({ kind: 'project', id: '7' })
    })
  })
})

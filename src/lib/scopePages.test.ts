import { describe, expect, it } from 'vitest'

import { defaultLayout, moveInLayout } from './layout'
import { type NavPage, pagesOfAll, projectsOnPage, showsPage } from './scopePages'

const hiding = (...pages: NavPage[]) =>
  defaultLayout().map((it) => ({ ...it, hidden: pages.includes(it.id as NavPage) }))
const software = ['software']
const a = { id: 1, kinds: software, layout: null }
const b = { id: 2, kinds: software, layout: hiding('nav.prs', 'nav.daily') }
const music = { id: 3, kinds: ['music'], layout: null }

describe('the pages of several projects', () => {
  it('are every page one of them shows, in the default order', () => {
    const moved = { ...b, layout: moveInLayout(b.layout, 'nav.instructions', 'nav', 0) }
    expect(pagesOfAll([moved, a])).toEqual(pagesOfAll([a]))
    expect(pagesOfAll([moved]).indexOf('nav.instructions')).toBe(pagesOfAll([moved]).length - 1)
    expect(pagesOfAll([b])).not.toContain('nav.prs')
  })

  it('go by the kinds too: the git side of one, the folders of the other', () => {
    expect(pagesOfAll([music])).not.toContain('nav.prs')
    expect(pagesOfAll([a])).not.toContain('nav.folders')
    expect(pagesOfAll([a, music])).toEqual(expect.arrayContaining(['nav.prs', 'nav.folders']))
  })

  it('never lose a page that cannot be hidden', () => {
    expect(showsPage({ kinds: software, layout: hiding('nav.features') }, 'nav.features')).toBe(true)
  })
})

describe('projectsOnPage', () => {
  it('leaves out the projects that hide the page, and names them', () => {
    expect(projectsOnPage([a, b, music], 'nav.prs')).toEqual({ shown: [a], leftOut: [b, music] })
    expect(projectsOnPage([a, b], 'nav.roadmap')).toEqual({ shown: [a, b], leftOut: [] })
  })

  it('shows all when every one hides it', () => {
    expect(projectsOnPage([b, music], 'nav.prs')).toEqual({ shown: [b, music], leftOut: [] })
    expect(projectsOnPage([], 'nav.prs')).toEqual({ shown: [], leftOut: [] })
  })
})

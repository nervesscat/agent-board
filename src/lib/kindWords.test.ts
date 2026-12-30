import { describe, expect, it } from 'vitest'

import en from '#/i18n/locales/en.json'
import { DEFAULT_TAG_SUGGESTIONS } from '#/lib/tags'
import { type Kind, KINDS } from '#/lib/kinds'
import { boardSentence, defaultTagSuggestionsFor, faultTagOf, leadKindOf } from '#/lib/kindWords'
import { layoutLabel } from '#/lib/layout'

/** A stand-in for i18next's `t` over the English file: a dotted key's text, with `{{board}}` filled in when given. */
const lookup = (key: string): string =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], en) as string
const t = ((key: string, options?: { board?: string }) =>
  lookup(key).replace('{{board}}', options?.board ?? '')) as never

describe('the words a lead kind gives the board', () => {
  it('the lead decides: the kind named as lead, else the first of the kinds in KINDS order', () => {
    expect(leadKindOf(['music', 'writing'], 'writing')).toBe('writing')
    expect(leadKindOf(['music', 'writing'], null)).toBe('music')
    // A lead that was removed from the kinds hands it on to the first one left.
    expect(leadKindOf(['writing'], 'music')).toBe('writing')
    // No kinds given: a project is software, as it always was.
    expect(leadKindOf(undefined, undefined)).toBe('software')
  })

  it('a software lead keeps the words the board always had (in English)', () => {
    expect(en.kindWords.board.software).toBe('Ongoing features')
    expect(en.layoutEditor.element.nav.features).toBe('Ongoing features')
    expect(boardSentence('software', t, 'ticketPage.archiveTip', 'kindWords.archiveTip')).toBe(
      en.ticketPage.archiveTip,
    )
    expect(boardSentence('software', t, 'stagesEditor.description', 'kindWords.stagesDescription')).toBe(
      en.stagesEditor.description,
    )
  })

  it('every kind has a board name in English, and each other kind has its own', () => {
    const names = KINDS.map((kind) => en.kindWords.board[kind])
    expect(names.every((name) => name.startsWith('Ongoing '))).toBe(true)
    expect(new Set(names).size).toBe(KINDS.length)
    expect(en.kindWords.board.music).toBe('Ongoing tracks')
  })

  it('the menu names the Ongoing page for the project lead, and no other element', () => {
    expect(layoutLabel('nav.features', t, 'music')).toBe('Ongoing tracks')
    expect(layoutLabel('nav.features', t, 'software')).toBe('Ongoing features')
    expect(layoutLabel('nav.features', t)).toBe('Ongoing features')
    expect(layoutLabel('nav.roadmap', t, 'music')).toBe(en.layoutEditor.element.nav.roadmap)
  })

  it('a non-software sentence names its own board in its own place', () => {
    expect(boardSentence('lawyer', t, 'ticketPage.archiveTip', 'kindWords.archiveTip')).toBe(
      'Take it off the board, with its lanes; the Archived tab on Ongoing matters brings it back',
    )
  })
})

describe('the fault tag', () => {
  it('software keeps Bug, and every other kind has its own word', () => {
    expect(faultTagOf('software')).toBe('Bug')
    expect(KINDS.filter((k) => k !== 'software').map(faultTagOf)).not.toContain('Bug')
    expect(faultTagOf('art')).toBe('Revision')
  })

  it('a new project is offered the built-in tags, with its fault tag in place of Bug', () => {
    const offered = (kinds: Kind[], lead: Kind) =>
      defaultTagSuggestionsFor(kinds, lead, DEFAULT_TAG_SUGGESTIONS)
    expect(offered(['software'], 'software')).toEqual(DEFAULT_TAG_SUGGESTIONS)
    expect(offered(['software', 'writing'], 'writing')).toEqual([
      'Revision',
      'UI',
      'Implementation',
      'Report',
    ])
  })

  it('a new project with no code is offered no word of a program', () => {
    expect(defaultTagSuggestionsFor(['writing'], 'writing', DEFAULT_TAG_SUGGESTIONS)).toEqual([
      'Revision',
      'Report',
    ])
    expect(defaultTagSuggestionsFor(['accountant', 'life'], 'accountant', DEFAULT_TAG_SUGGESTIONS)).toEqual([
      'Discrepancy',
      'Report',
    ])
  })
})

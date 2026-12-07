import { describe, expect, it } from 'vitest'

import {
  cleanKinds,
  DEFAULT_KINDS,
  FOLDER_SIDE_PAGES,
  GIT_SIDE_PAGES,
  hasGitSide,
  isKind,
  KINDS,
  NON_SOFTWARE_PHASES,
  presetPhases,
  principalOf,
  secondaryKinds,
  toggleKind,
  visibleNavPages,
} from './kinds'

describe('isKind', () => {
  it('accepts the ten kinds and nothing else', () => {
    expect(KINDS).toEqual([
      'software',
      'music',
      'art',
      'writing',
      'video',
      'research',
      'lawyer',
      'accountant',
      'cybersecurity',
      'life',
    ])
    for (const k of KINDS) expect(isKind(k)).toBe(true)
    expect(isKind('Music')).toBe(false)
    expect(isKind('game')).toBe(false)
    expect(isKind('Lawyer')).toBe(false)
    expect(isKind(undefined)).toBe(false)
  })
})

describe('cleanKinds', () => {
  it('keeps the valid kinds once, in the order KINDS gives them', () => {
    expect(cleanKinds(['art', 'music', 'art'])).toEqual(['music', 'art'])
  })
  it('is null when no kind is valid', () => {
    expect(cleanKinds([])).toBeNull()
    expect(cleanKinds(['game'])).toBeNull()
  })
})

describe('hasGitSide', () => {
  it('is true only when software is among the kinds', () => {
    expect(hasGitSide(['software'])).toBe(true)
    expect(hasGitSide(['music', 'software'])).toBe(true)
    expect(hasGitSide(['music'])).toBe(false)
    expect(hasGitSide(['art', 'video'])).toBe(false)
    // The professional kinds keep no git side either; a team whose work includes code adds software.
    expect(hasGitSide(['lawyer', 'accountant', 'cybersecurity', 'life'])).toBe(false)
    expect(hasGitSide(['cybersecurity', 'software'])).toBe(true)
  })
  it('treats a project with no kinds given as software', () => {
    expect(hasGitSide(undefined)).toBe(true)
    expect(hasGitSide(null)).toBe(true)
    expect(DEFAULT_KINDS).toEqual(['software'])
  })
})

describe('presetPhases', () => {
  it('keeps the built-in list (null) for a project with software', () => {
    expect(presetPhases(['software'])).toBeNull()
    expect(presetPhases(['software', 'music'])).toBeNull()
  })
  it('gives a project with no software its own preset', () => {
    expect(presetPhases(['music'])).toEqual(NON_SOFTWARE_PHASES)
    expect(presetPhases(['writing', 'research'])).toEqual(['Implementation', 'Summary'])
  })
})

describe('visibleNavPages', () => {
  const pages = [
    'nav.overview',
    'nav.prs',
    'nav.features',
    'nav.previews',
    'nav.workflow',
    'nav.cleanup',
    'nav.repositories',
  ]
  it('keeps every page of a software project', () => {
    expect(visibleNavPages(pages, ['software'])).toEqual(pages)
  })
  it('drops the git-side pages of a project with no software kind, and keeps the rest in order', () => {
    expect(visibleNavPages(pages, ['music'])).toEqual(['nav.overview', 'nav.features', 'nav.workflow'])
  })
  it('hides the folders page of a software project, and keeps its git-side pages', () => {
    const withFolders = [...pages, 'nav.folders']
    expect(visibleNavPages(withFolders, ['software'])).toEqual(pages)
    expect(visibleNavPages(withFolders, ['software', 'music'])).toEqual(pages)
  })
  it('keeps the folders page of a project with no software kind, and hides its git-side pages', () => {
    expect(visibleNavPages([...pages, 'nav.folders'], ['music'])).toEqual([
      'nav.overview',
      'nav.features',
      'nav.workflow',
      'nav.folders',
    ])
  })
  it('names the folders page apart from the git-side pages', () => {
    expect([...FOLDER_SIDE_PAGES]).toEqual(['nav.folders'])
    expect(GIT_SIDE_PAGES).not.toContain('nav.folders')
  })
  it("names the git-side pages it hides; the Workflow page is every kind's", () => {
    expect([...GIT_SIDE_PAGES].sort()).toEqual(['nav.cleanup', 'nav.previews', 'nav.prs', 'nav.repositories'])
  })
})

describe('principalOf and secondaryKinds', () => {
  it('is the named principal while it is one of the kinds, else the first kind in KINDS order', () => {
    expect(principalOf(['music', 'software'], 'music')).toBe('music')
    expect(principalOf(['music', 'software'], null)).toBe('software')
    expect(principalOf(['video', 'music'], 'software')).toBe('music')
    expect(principalOf(null, null)).toBe('software')
  })
  it('lists the secondary kinds: the kinds minus the principal, in KINDS order', () => {
    expect(secondaryKinds(['music', 'software', 'art'], 'art')).toEqual(['software', 'music'])
    expect(secondaryKinds(['software'], 'software')).toEqual([])
  })
  it('makes the first remaining kind the principal when the principal is removed', () => {
    const kinds = toggleKind(['art', 'music', 'life'], 'art')
    expect(principalOf(kinds, 'art')).toBe('music')
    expect(principalOf(toggleKind(['music'], 'music'), 'music')).toBe('music')
  })
})

describe('toggleKind', () => {
  it('adds a kind in KINDS order and removes one, but never the last', () => {
    expect(toggleKind(['software'], 'music')).toEqual(['software', 'music'])
    expect(toggleKind(['music'], 'software')).toEqual(['software', 'music'])
    expect(toggleKind(['software', 'music'], 'software')).toEqual(['music'])
    expect(toggleKind(['music'], 'music')).toEqual(['music'])
  })
})

import { describe, expect, it } from 'vitest'

import {
  NO_CHOICE,
  NO_FILTER,
  UNASSIGNED,
  type Filter,
  type FilterRow,
  assigneeOptions,
  choiceOf,
  facetCounts,
  filterTree,
  hasChoiceParams,
  knownChoice,
  matches,
  keepOrder,
  paramsOf,
  savedChoice,
  searchText,
  tagOptions,
} from './roadmapFilter'

const NOW = new Date(2026, 11, 20, 12, 0) // 20 December 2026, noon, local time
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString()

const row = (over: Partial<FilterRow> & { id: number }): FilterRow => ({
  title: `ticket ${over.id}`,
  assignee: '',
  status: 'in_progress',
  tags: [],
  complexity: 'mid',
  repoId: 1,
  updatedAt: at(0),
  ...over,
})
const f = (over: Partial<Filter>): Filter => ({ ...NO_FILTER, ...over })
const none = f({})
/** Tickets with no lanes. */
const alone = (rows: FilterRow[]) => rows.map((r) => ({ ...r, lanes: [] }))

describe('choiceOf and paramsOf', () => {
  it('reads a tag given twice with a comma in one value as two tags, one of them a bracketed text', () => {
    expect(choiceOf({ tag: '%5B1%2C2%5D,x' }).tag).toEqual(['[1,2]', 'x'])
  })

  it('reads the lists of the URL, drops unknown values and repeats', () => {
    const c = choiceOf({
      show: 'blocked',
      stage: 'review,in_progress,review',
      complexity: 'high,huge,high',
      repo: '2,x,0,2',
      updated: 'custom',
      from: '2026-12-01',
      to: 'soon',
    })
    expect(c).toEqual({
      show: 'blocked',
      stage: ['review', 'in_progress'],
      tag: [],
      who: [],
      complexity: ['high'],
      repo: [2],
      updated: 'custom',
      from: '2026-12-01',
      to: '',
    })
  })

  it('writes no param for the default choice, and back again', () => {
    expect(paramsOf(NO_CHOICE)).toEqual({})
    expect(hasChoiceParams(paramsOf(NO_CHOICE))).toBe(false)
    const c = choiceOf({ stage: 'review', tag: 'UI,Roadmap', who: '-', repo: '3', show: 'review', q: 'x' })
    expect(paramsOf(c, 'x')).toEqual({
      show: 'review',
      stage: 'review',
      tag: 'UI,Roadmap',
      who: '-',
      repo: '3',
      q: 'x',
    })
    expect(choiceOf(paramsOf(c))).toEqual(c)
  })

  it('keeps a tag with a comma or a percent sign through the URL, as one tag', () => {
    const tags = ['Auth,Board', '100%', 'a%2Cb', 'UI']
    const c = { ...NO_CHOICE, tag: tags, stage: ['in_progress'] }
    expect(choiceOf(paramsOf(c)).tag).toEqual(tags)
    expect(choiceOf(paramsOf(c)).stage).toEqual(['in_progress'])
  })

  it('keeps the custom dates only with the custom range', () => {
    expect(paramsOf(choiceOf({ updated: '7d', from: '2026-12-01' }))).toEqual({ updated: '7d' })
    expect(paramsOf(choiceOf({ updated: 'custom', from: '2026-12-01' }))).toEqual({
      updated: 'custom',
      from: '2026-12-01',
    })
  })

  it('reads a stored choice, and not the default or a broken one', () => {
    expect(savedChoice({ show: 'all', stage: [], updated: 'any' })).toBeUndefined()
    expect(savedChoice('nonsense')).toBeUndefined()
    expect(savedChoice({ show: 'review', stage: ['review'], complexity: ['max', 'nope'] })).toEqual({
      ...NO_CHOICE,
      show: 'review',
      stage: ['review'],
      complexity: ['max'],
    })
  })
})

describe('knownChoice', () => {
  it('drops the stages and repos the project does not have, and keeps the rest', () => {
    const c = { ...NO_CHOICE, stage: ['review', 'gone'], repo: [2, 9], tag: ['UI'] }
    expect(knownChoice(c, { stages: ['review', 'in_progress'], repos: [1, 2] })).toEqual({
      ...c,
      stage: ['review'],
      repo: [2],
    })
  })

  it('leaves a choice that names only what the project has as it is', () => {
    const c = { ...NO_CHOICE, stage: ['review'], repo: [1] }
    expect(knownChoice(c, { stages: ['review'], repos: [1] })).toEqual(c)
  })

  it('stops a deleted repo from hiding every row', () => {
    const rows = [row({ id: 1, repoId: 1 }), row({ id: 2, repoId: 1 })]
    const deleted = { ...NO_CHOICE, repo: [9] }
    expect(
      filterTree(
        rows.map((r) => ({ ...r, lanes: [] })),
        deleted,
        '',
        NOW,
      ),
    ).toEqual([])
    const known = knownChoice(deleted, { stages: [], repos: [1] })
    expect(
      filterTree(
        rows.map((r) => ({ ...r, lanes: [] })),
        known,
        '',
        NOW,
      ),
    ).toHaveLength(2)
  })
})

describe('matches', () => {
  const r = row({
    id: 12,
    title: 'Import the Feed',
    assignee: 'enrique',
    status: 'review',
    tags: ['UI', 'Roadmap'],
    complexity: 'high',
    repoId: 2,
    updatedAt: at(3),
  })

  it('keeps every row with no field set', () => {
    expect(matches(r, none, '', NOW)).toBe(true)
  })

  it('ORs the values of one field and ANDs the fields', () => {
    expect(matches(r, f({ stage: ['in_progress', 'review'] }), '', NOW)).toBe(true)
    expect(matches(r, f({ stage: ['blocked'] }), '', NOW)).toBe(false)
    expect(matches(r, f({ stage: ['review'], complexity: ['high', 'max'] }), '', NOW)).toBe(true)
    expect(matches(r, f({ stage: ['review'], complexity: ['low'] }), '', NOW)).toBe(false)
  })

  it('matches tags in any casing', () => {
    expect(matches(r, f({ tag: ['ui'] }), '', NOW)).toBe(true)
    expect(matches(r, f({ tag: ['Bug', 'ROADMAP'] }), '', NOW)).toBe(true)
    expect(matches(r, f({ tag: ['Bug'] }), '', NOW)).toBe(false)
  })

  it('reads - as unassigned', () => {
    expect(matches(row({ id: 1, assignee: '' }), f({ who: [UNASSIGNED] }), '', NOW)).toBe(true)
    expect(matches(r, f({ who: [UNASSIGNED] }), '', NOW)).toBe(false)
    expect(matches(r, f({ who: ['enrique', UNASSIGNED] }), '', NOW)).toBe(true)
  })

  it('keeps a name that reads - apart from Unassigned, in the matching', () => {
    const dash = row({ id: 4, assignee: '-' })
    expect(matches(dash, f({ who: [UNASSIGNED] }), '', NOW)).toBe(false)
    expect(matches(dash, f({ who: ['-'] }), '', NOW)).toBe(true)
    expect(matches(row({ id: 5, assignee: '~' }), f({ who: [UNASSIGNED] }), '', NOW)).toBe(false)
    expect(matches(row({ id: 6, assignee: '%2D' }), f({ who: ['-'] }), '', NOW)).toBe(false)
  })

  it('keeps the repo field to the rows of its repos, and a row with no repo to none', () => {
    expect(matches(r, f({ repo: [2] }), '', NOW)).toBe(true)
    expect(matches(r, f({ repo: [1] }), '', NOW)).toBe(false)
    expect(matches(row({ id: 2, repoId: null }), f({ repo: [1] }), '', NOW)).toBe(false)
  })

  it('reads the updated presets from now', () => {
    expect(matches(row({ id: 1, updatedAt: at(0.5) }), f({ updated: '1d' }), '', NOW)).toBe(true)
    expect(matches(row({ id: 1, updatedAt: at(2) }), f({ updated: '1d' }), '', NOW)).toBe(false)
    expect(matches(row({ id: 1, updatedAt: at(6) }), f({ updated: '7d' }), '', NOW)).toBe(true)
    expect(matches(row({ id: 1, updatedAt: at(8) }), f({ updated: '7d' }), '', NOW)).toBe(false)
    expect(matches(row({ id: 1, updatedAt: at(29) }), f({ updated: '30d' }), '', NOW)).toBe(true)
    expect(matches(row({ id: 1, updatedAt: at(31) }), f({ updated: '30d' }), '', NOW)).toBe(false)
  })

  it('reads a custom range in local days, both ends included', () => {
    const late = new Date(2026, 11, 10, 23, 30).toISOString()
    const early = new Date(2026, 11, 9, 0, 5).toISOString()
    const range = f({ updated: 'custom', from: '2026-12-10', to: '2026-12-12' })
    expect(matches(row({ id: 1, updatedAt: late }), range, '', NOW)).toBe(true)
    expect(matches(row({ id: 1, updatedAt: early }), range, '', NOW)).toBe(false)
    expect(
      matches(row({ id: 1, updatedAt: late }), f({ updated: 'custom', to: '2026-12-09' }), '', NOW),
    ).toBe(false)
    expect(
      matches(row({ id: 1, updatedAt: late }), f({ updated: 'custom', from: '2026-12-10' }), '', NOW),
    ).toBe(true)
  })

  it('searches the id, the title, the assignee and the tags, in any casing', () => {
    expect(matches(r, none, '#12', NOW)).toBe(true)
    expect(matches(r, none, '12', NOW)).toBe(true)
    expect(matches(r, none, '#13', NOW)).toBe(false)
    expect(matches(r, none, 'feed', NOW)).toBe(true)
    expect(matches(r, none, 'ENRIQ', NOW)).toBe(true)
    expect(matches(r, none, 'roadm', NOW)).toBe(true)
    expect(matches(r, none, 'billing', NOW)).toBe(false)
    expect(matches(r, f({ stage: ['blocked'] }), 'feed', NOW)).toBe(false)
  })
})

describe('filterTree', () => {
  const lane = (over: Partial<FilterRow> & { id: number }) => row({ status: 'in_progress', ...over })
  const tree = [
    {
      ...row({ id: 1, title: 'Alpha', status: 'review', tags: ['UI'] }),
      lanes: [lane({ id: 11, title: 'Alpha docs', tags: ['Docs'] }), lane({ id: 12, title: 'Alpha tests' })],
    },
    {
      ...row({ id: 2, title: 'Beta', status: 'in_progress' }),
      lanes: [lane({ id: 21, title: 'Beta docs', tags: ['Docs'] })],
    },
    { ...row({ id: 3, title: 'Gamma', status: 'blocked' }), lanes: [] },
  ]

  it('shows a ticket with all its lanes when the ticket matches', () => {
    const out = filterTree(tree, f({ stage: ['review'] }), '', NOW)
    expect(out.map((x) => x.ticket.id)).toEqual([1])
    expect(out[0]!.lanes.map((l) => l.id)).toEqual([11, 12])
  })

  it('shows a ticket with only its matching lanes when a lane matches', () => {
    const out = filterTree(tree, f({ tag: ['docs'] }), '', NOW)
    expect(out.map((x) => [x.ticket.id, x.lanes.map((l) => l.id)])).toEqual([
      [1, [11]],
      [2, [21]],
    ])
  })

  it('leaves out a ticket with no match of its own or in its lanes', () => {
    expect(filterTree(tree, f({ tag: ['Bug'] }), '', NOW)).toEqual([])
    expect(filterTree(tree, none, '', NOW).map((x) => x.lanes.length)).toEqual([2, 1, 0])
  })

  it('applies the search to the tickets and the lanes alike', () => {
    const out = filterTree(tree, none, 'tests', NOW)
    expect(out.map((x) => [x.ticket.id, x.lanes.map((l) => l.id)])).toEqual([[1, [12]]])
  })
})

describe('the assignee values in the URL and in storage', () => {
  const names = [UNASSIGNED, '-', '~', '%2D', '%', 'a,b', 'enrique']

  it('keep Unassigned and a name that reads - as two values through the URL', () => {
    const c = { ...NO_CHOICE, who: names }
    expect(choiceOf(paramsOf(c)).who).toEqual(names)
    expect(paramsOf({ ...NO_CHOICE, who: [UNASSIGNED] }).who).toBe('-')
    expect(paramsOf({ ...NO_CHOICE, who: ['-'] }).who).toBe('%2D')
  })

  it('keep a name with a space, a tab or a comma at its ends or inside it, exactly, through the URL', () => {
    const spaced = [' Ana', 'Ana ', '\tAna', ' ', 'Ana Lee', 'a, b', ' 100%', '%20Ana', ' -']
    const c = { ...NO_CHOICE, who: spaced, tag: [' UI', 'UI '] }
    const back = choiceOf(paramsOf(c))
    expect(back.who).toEqual(spaced)
    expect(back.tag).toEqual([' UI', 'UI '])
  })

  it('still trims the spaces around a hand-typed list, as it always has', () => {
    expect(choiceOf({ who: ' Ana , Bo ' }).who).toEqual(['Ana', 'Bo'])
  })

  it('keep the same two values in the stored choice', () => {
    const c = { ...NO_CHOICE, who: names }
    expect(savedChoice(JSON.parse(JSON.stringify(c)))).toEqual(c)
  })

  it('reads a URL who=- as Unassigned, and a name - as %2D', () => {
    expect(choiceOf({ who: '-' }).who).toEqual([UNASSIGNED])
    expect(choiceOf({ who: '%2D' }).who).toEqual(['-'])
    expect(choiceOf({ who: '-,%2D' }).who).toEqual([UNASSIGNED, '-'])
  })

  it('counts Unassigned and a name - apart', () => {
    const rows2 = [row({ id: 1, assignee: '' }), row({ id: 2, assignee: '-' })]
    const who = facetCounts(alone(rows2), none, '', NOW, 'who')
    expect([who.get(UNASSIGNED), who.get('-')]).toEqual([1, 1])
  })
})

describe('counts and options', () => {
  const rows = [
    row({ id: 1, status: 'review', tags: ['UI', 'Roadmap'], assignee: 'enrique', complexity: 'high' }),
    row({ id: 2, status: 'review', tags: ['ui'], assignee: '', complexity: 'low' }),
    row({ id: 3, status: 'blocked', tags: ['Roadmap'], assignee: 'enrique', complexity: 'high', repoId: 2 }),
  ]

  it('counts each option over the rows the other fields leave', () => {
    const picked = f({ complexity: ['high'] })
    const stage = facetCounts(alone(rows), picked, '', NOW, 'stage')
    expect([stage.get('review'), stage.get('blocked')]).toEqual([1, 1])
    const who = facetCounts(alone(rows), f({ stage: ['review'] }), '', NOW, 'who')
    expect([who.get('enrique'), who.get(UNASSIGNED)]).toEqual([1, 1])
    const tags = facetCounts(alone(rows), none, '', NOW, 'tag')
    expect([tags.get('ui'), tags.get('roadmap')]).toEqual([2, 2])
    expect(facetCounts(alone(rows), none, '', NOW, 'repo').get('2')).toBe(1)
  })

  it('counts a ticket once, with its lanes: what the list shows once the option is picked', () => {
    const lane = (id: number) => row({ id, status: 'review', tags: ['UI'] })
    const tree = [
      { ...rows[0]!, lanes: [lane(11), lane(12)] },
      { ...rows[2]!, lanes: [lane(13)] },
    ]
    const stage = facetCounts(tree, none, '', NOW, 'stage')
    expect(stage.get('review')).toBe(2)
    expect(stage.get('review')).toBe(filterTree(tree, f({ stage: ['review'] }), '', NOW).length)
    expect(facetCounts(tree, none, '', NOW, 'tag').get('ui')).toBe(2)
  })

  it('lists the tags most used first and the assignees by name', () => {
    expect(tagOptions(rows)).toEqual(['Roadmap', 'UI'])
    expect(assigneeOptions(rows)).toEqual(['enrique'])
  })
})

describe('keepOrder', () => {
  it('takes the names in the order it is given when it has no order yet', () => {
    expect(keepOrder([], ['UI', 'Billing'])).toEqual(['UI', 'Billing'])
  })

  it('keeps the order it had, whatever the names now say, and drops a name no longer listed', () => {
    expect(keepOrder(['UI', 'Billing', 'Roadmap'], ['Billing', 'Roadmap', 'UI'])).toEqual([
      'UI',
      'Billing',
      'Roadmap',
    ])
    expect(keepOrder(['UI', 'Billing', 'Roadmap'], ['Roadmap', 'UI'])).toEqual(['UI', 'Roadmap'])
  })

  it('puts a name added since the order was taken at the end, in the order given', () => {
    expect(keepOrder(['UI', 'Billing'], ['Billing', 'Ops', 'UI', 'Ask'])).toEqual([
      'UI',
      'Billing',
      'Ops',
      'Ask',
    ])
  })

  it('keeps a tag in its place when its casing changes, and shows it in the casing it has now', () => {
    const lower = (name: string) => name.toLowerCase()
    expect(keepOrder(['ui', 'Billing'], ['Billing', 'UI'], lower)).toEqual(['UI', 'Billing'])
    expect(keepOrder(['UI', 'Billing'], ['billing', 'ui'], lower)).toEqual(['ui', 'billing'])
  })
})

describe('a whole JSON value in a list', () => {
  it('reads a hand-typed tag that is one JSON array as one tag, not split on its comma', () => {
    expect(choiceOf({ tag: '[1,2]' }).tag).toEqual(['[1,2]'])
    expect(choiceOf({ tag: '[1,2],UI' }).tag).toEqual(['[1', '2]', 'UI'])
    expect(choiceOf({ tag: 'UI,Bug' }).tag).toEqual(['UI', 'Bug'])
  })

  it('reads an escaped array, and a name in brackets, as one item', () => {
    expect(choiceOf({ tag: '%5B1%2C2%5D' }).tag).toEqual(['[1,2]'])
    expect(choiceOf({ who: '[1]' }).who).toEqual(['[1]'])
  })

  it('writes a tag that starts with a bracket so it reads back as the same tags', () => {
    const tags = [['[1,2]'], ['[1', '2]'], ['[1]', 'UI'], ['{"a":1}']]
    for (const t of tags) {
      expect(choiceOf(paramsOf({ ...NO_CHOICE, tag: t })).tag).toEqual(t)
      expect(choiceOf(paramsOf({ ...NO_CHOICE, who: t })).who).toEqual(t)
    }
    expect(paramsOf({ ...NO_CHOICE, tag: ['[1]'] }).tag).toBe('%5B1]')
  })
})

describe('searchText', () => {
  it('searches a text as typed, numbers included', () => {
    expect(searchText('feed')).toBe('feed')
    expect(searchText('12')).toBe('12')
    expect(searchText('1.0')).toBe('1.0')
    expect(searchText('[1')).toBe('[1')
    expect(searchText('')).toBe('')
    expect(searchText(undefined)).toBeUndefined()
  })

  it('reads a JSON object, array, boolean or null as no search, as the address does', () => {
    expect(searchText('{"a":1}')).toBeUndefined()
    expect(searchText('[1,2]')).toBeUndefined()
    expect(searchText('true')).toBeUndefined()
    expect(searchText('null')).toBeUndefined()
  })
})

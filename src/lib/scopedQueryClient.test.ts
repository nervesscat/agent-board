import { describe, expect, it } from 'vitest'

import { ScopedQueryClient } from './scopedQueryClient'

/** The keys of the queries a refresh of `queryKey` marks to be read again. */
async function refreshed(
  queryKey: readonly unknown[],
  cached: readonly (readonly unknown[])[],
  exact = false,
) {
  const qc = new ScopedQueryClient()
  for (const key of cached) qc.setQueryData(key, [])
  await qc.invalidateQueries({ queryKey, exact })
  return cached.filter((key) => qc.getQueryState(key)?.isInvalidated)
}

describe('ScopedQueryClient', () => {
  const lists = [
    ['tickets', '7', 'root'],
    ['tickets', '3', 'root'],
    ['tickets', '3,7', 'root'],
    ['tickets', '3,9', 'root'],
    ['tickets', 'all', 'root', 'words'],
    ['prs', 'all'],
  ]

  it('a change in one project refreshes its lists and those of several it is among', async () => {
    const expected = [lists[0], lists[2], lists[4]]
    expect(await refreshed(['tickets', '7'], lists)).toEqual(expected)
    expect(await refreshed(['tickets', 7], lists)).toEqual(expected.slice(1))
    // One list of the project: the others of several projects have what changed too.
    expect(await refreshed(['tickets', '7', 'root'], lists)).toEqual(expected)
  })

  it('a change on a page of several refreshes the lists that share one of them', async () => {
    expect(await refreshed(['tickets', '3,7'], lists)).toEqual(lists.slice(0, 5))
    expect(await refreshed(['tickets', '3,9'], lists)).toEqual([lists[1], lists[2], lists[3], lists[4]])
    expect(await refreshed(['tickets', 'all'], lists)).toEqual(lists.slice(0, 5))
  })

  it('refreshes the one list named exactly, and no other that shares its projects', async () => {
    expect(await refreshed(['tickets', '3,7', 'root'], lists, true)).toEqual([lists[2]])
    expect(await refreshed(['tickets', '7', 'root'], lists, true)).toEqual([lists[0]])
  })

  it('leaves what is no project list as it was', async () => {
    const cached = [
      ['daily', '2026-01-02', '3,7'],
      ['ticket', '7'],
      ['ticket', 'all'],
    ]
    expect(await refreshed(['daily'], cached)).toEqual([cached[0]])
    expect(await refreshed(['daily', '2026-01-02'], cached)).toEqual([cached[0]])
  })
})

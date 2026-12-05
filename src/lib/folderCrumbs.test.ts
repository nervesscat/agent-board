import { describe, expect, it } from 'vitest'

import { crumbsOf } from './folderCrumbs'

describe('crumbsOf', () => {
  it('starts a POSIX path at the root, and a backslash in a name is a character', () => {
    expect(crumbsOf('/')).toEqual([{ label: '/', path: '/' }])
    expect(crumbsOf('/home/me')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'me', path: '/home/me' },
    ])
    expect(crumbsOf('/home/a\\b')).toEqual([
      { label: '/', path: '/' },
      { label: 'home', path: '/home' },
      { label: 'a\\b', path: '/home/a\\b' },
    ])
  })

  it('starts a drive path at its drive, and each crumb opens the path down to it', () => {
    expect(crumbsOf('C:\\Users\\me')).toEqual([
      { label: 'C:', path: 'C:\\' },
      { label: 'Users', path: 'C:\\Users' },
      { label: 'me', path: 'C:\\Users\\me' },
    ])
  })

  it('keeps the server and share of a UNC path as the first crumb, which opens the share', () => {
    expect(crumbsOf('\\\\nas\\music\\album')).toEqual([
      { label: '\\\\nas\\music', path: '\\\\nas\\music' },
      { label: 'album', path: '\\\\nas\\music\\album' },
    ])
    expect(crumbsOf('\\\\nas\\music')).toEqual([{ label: '\\\\nas\\music', path: '\\\\nas\\music' }])
  })
})

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The api module reaches the database at import; point it at a throwaway directory before anything loads it.
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-fs-')))
process.env.DATA_DIR = path.join(tmp, 'data')

// root reads and writes any folder, so the permission cases cannot be made to fail here.
const ROOT = process.getuid?.() === 0
// A case root cannot fail is skipped, with the reason printed; elsewhere it runs.
const itUnlessRoot = (name: string, reason: string) => {
  if (ROOT) console.log(`skipped: ${name}: ${reason}`)
  return ROOT ? it.skip : it
}

const dir = (...parts: string[]) => {
  const p = path.join(tmp, ...parts)
  fs.mkdirSync(p, { recursive: true })
  return p
}

let fixture: string
beforeAll(() => {
  fixture = dir('picker')
  fs.mkdirSync(path.join(fixture, 'Masters'))
  fs.mkdirSync(path.join(fixture, 'Drafts', '.git'), { recursive: true })
  fs.mkdirSync(path.join(fixture, '.cache'))
  fs.mkdirSync(path.join(fixture, 'node_modules'))
  fs.writeFileSync(path.join(fixture, 'notes.txt'), 'private contents')
  fs.symlinkSync(path.join(fixture, 'Masters'), path.join(fixture, 'Linked'))
  fs.symlinkSync(path.join(fixture, 'notes.txt'), path.join(fixture, 'LinkedFile'))
  fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(fixture, 'Broken'))
}, 60_000)

async function call(method: string, pathname: string, body?: unknown, as: 'human' | 'agent' = 'human') {
  const { api } = await import('./api')
  const { api: guard } = await import('./http')
  const handle = guard(({ request, actor }: { request: Request; actor: string }) =>
    api.handle(request, actor),
  )
  const request = new Request(`http://localhost${pathname}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(as === 'agent' ? { authorization: 'Bearer token-of-test' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const res = await handle({ request, actor: as === 'agent' ? 'claude' : 'enrique' })
  return { status: res.status, body: (await res.json()) as any }
}

const list = (query: string, as: 'human' | 'agent' = 'human') =>
  call('GET', `/api/fs/dirs${query}`, undefined, as)
const names = (body: { entries: { name: string }[] }) => body.entries.map((e) => e.name)

describe('GET /api/fs/dirs lists names and flags only', () => {
  it('lists the folders of a folder, a symlink to a folder included, never files', async () => {
    const { status, body } = await list(`?path=${encodeURIComponent(fixture)}`)
    expect(status).toBe(200)
    expect(names(body)).toEqual(['Drafts', 'Linked', 'Masters'])
    expect(Object.keys(body.entries[0]).sort()).toEqual(['isRepo', 'name', 'path'])
    expect(body.path).toBe(fixture)
    expect(body.truncated).toBe(false)
    expect(body.writable).toBe(true)
    expect(JSON.stringify(body)).not.toContain('private contents')
    expect(body.entries.find((e: { name: string }) => e.name === 'Drafts').isRepo).toBe(true)
  })

  it('hides dot folders by default and shows them with hidden=1', async () => {
    const hidden = await list(`?path=${encodeURIComponent(fixture)}&hidden=1`)
    expect(names(hidden.body)).toEqual(['.cache', 'Drafts', 'Linked', 'Masters'])
    const shown = await list(`?path=${encodeURIComponent(fixture)}&hidden=0`)
    expect(names(shown.body)).not.toContain('.cache')
  })

  it('refuses a relative path with 400 and resolves nothing against the working directory', async () => {
    const { status, body } = await list('?path=music')
    expect(status).toBe(400)
    expect(body.error).toBe('give an absolute path, not "music"')
    expect(body.code).toBe('relative')
  })

  it('quotes a path with a space in front of it in its refusal, so the space shows', async () => {
    const { status, body } = await list(`?path=${encodeURIComponent(` ${fixture}`)}`)
    expect(status).toBe(400)
    expect(body.code).toBe('relative')
    expect(body.error).toBe(`give an absolute path, not " ${fixture}"`)
  })

  it('refuses a relative path that holds a tab with the relative code, not control-character', async () => {
    const { status, body } = await list(`?path=${encodeURIComponent('music\tx')}`)
    expect(status).toBe(400)
    expect(body.code).toBe('relative')
  })

  it('refuses a file with 400 "is not a folder"', async () => {
    const { status, body } = await list(`?path=${encodeURIComponent(path.join(fixture, 'notes.txt'))}`)
    expect(status).toBe(400)
    expect(body.error).toContain('is not a folder')
    expect(body.code).toBe('not-folder')
  })

  it('answers a missing path with 404 that says it does not exist on this machine', async () => {
    const missing = path.join(tmp, 'no-such-folder')
    const { status, body } = await list(`?path=${encodeURIComponent(missing)}`)
    expect(status).toBe(404)
    expect(body.error).toBe(`${missing} does not exist on this machine`)
    expect(body.code).toBe('missing')
  })

  it('does not list a symlink to a file, nor a broken one', async () => {
    const { body } = await list(`?path=${encodeURIComponent(fixture)}&hidden=1`)
    expect(names(body)).not.toContain('LinkedFile')
    expect(names(body)).not.toContain('Broken')
  })

  itUnlessRoot('unreadable folder', 'the test process runs as root, which reads every folder')(
    'answers an unreadable folder with 403 "the board\'s user cannot read"',
    async () => {
      const locked = dir('locked')
      fs.chmodSync(locked, 0o000)
      try {
        const { status, body } = await list(`?path=${encodeURIComponent(locked)}`)
        expect(status).toBe(403)
        expect(body.error).toBe(`the board's user cannot read ${locked}`)
        expect(body.code).toBe('unreadable')
      } finally {
        fs.chmodSync(locked, 0o755)
      }
    },
  )

  itUnlessRoot('writable false', 'the test process runs as root, which writes every folder')(
    'marks a folder with writable:false when the board cannot write to it',
    async () => {
      if (ROOT) return // skipped as root, the reason printed by itUnlessRoot above
      const readOnly = dir('read-only')
      fs.chmodSync(readOnly, 0o555)
      try {
        const { body } = await list(`?path=${encodeURIComponent(readOnly)}`)
        expect(body.writable).toBe(false)
      } finally {
        fs.chmodSync(readOnly, 0o755)
      }
    },
  )

  it('does not list a folder whose name holds a control character, and lists the others', async () => {
    const parent = dir('control-names')
    for (const name of ['Plain', 'tab\there', 'new\nline']) fs.mkdirSync(path.join(parent, name))
    const { status, body } = await list(`?path=${encodeURIComponent(parent)}`)
    expect(status).toBe(200)
    expect(names(body)).toEqual(['Plain'])
  })

  it('truncates at 1000 entries and says so', async () => {
    const big = dir('big')
    for (let i = 0; i < 1001; i++) fs.mkdirSync(path.join(big, `f${String(i).padStart(4, '0')}`))
    const { body } = await list(`?path=${encodeURIComponent(big)}`)
    expect(body.entries).toHaveLength(1000)
    expect(body.truncated).toBe(true)
  })

  it('answers an agent with 403 and no token with 401', async () => {
    const agent = await list(`?path=${encodeURIComponent(fixture)}`, 'agent')
    expect(agent.status).toBe(403)
    expect(agent.body.error).toBe('only the human browses folders on this machine')

    // No token at all, with the account made (a board without one answers 409 setup, not 401).
    const { db, schema } = await import('#/db')
    db.insert(schema.account).values({ id: 1, name: 'Enrique', userHandle: 'AAAA' }).run()
    const { admit } = await import('./auth')
    const { readAuthMode } = await import('./config')
    // Straight to the board on this machine, as the guard wants it (auth.test.ts does the same).
    const anonymous = new Request(`http://localhost/api/fs/dirs?path=${encodeURIComponent(fixture)}`, {
      headers: { host: 'localhost:47100' },
    })
    const admission = await admit(anonymous, '/api/fs/dirs', readAuthMode({}), null)
    expect(admission.kind).toBe('refuse')
    if (admission.kind === 'refuse') expect(admission.response.status).toBe(401)
  })
})

describe('POST /api/fs/dirs creates one folder in a writable parent', () => {
  it('creates the folder and answers 201 with its path', async () => {
    const parent = dir('create-ok')
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name: 'Masters' })
    expect(status).toBe(201)
    expect(body).toEqual({ name: 'Masters', path: path.join(parent, 'Masters'), parent })
    expect(fs.statSync(path.join(parent, 'Masters')).isDirectory()).toBe(true)
  })

  it('refuses a name that is empty, has a separator, is . or .., a control character (C0 or C1), or is over 255 bytes', async () => {
    const parent = dir('create-names')
    // 86 CJK characters are 258 bytes: past the file system's 255-byte limit, though only 86 characters.
    const refused = [
      '',
      '   ',
      'a/b',
      'a\\b',
      '.',
      '..',
      'tab\there',
      'new\nline',
      'C1\u0085here',
      'x'.repeat(256),
      '漢'.repeat(86),
    ]
    for (const name of refused) {
      const { status, body } = await call('POST', '/api/fs/dirs', { parent, name })
      expect(status, JSON.stringify(name)).toBe(400)
      expect(body.error).toMatch(/^a folder name is one name/)
      expect(body.code).toBe('invalid-name')
    }
    expect(fs.readdirSync(parent)).toEqual([])
  })

  it('accepts a name of exactly 255 characters', async () => {
    const parent = dir('create-long')
    const name = 'y'.repeat(255)
    expect((await call('POST', '/api/fs/dirs', { parent, name })).status).toBe(201)
  })

  it('accepts a name of 85 CJK characters, which is exactly 255 bytes', async () => {
    const parent = dir('create-cjk')
    const name = '漢'.repeat(85)
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name })
    expect(status).toBe(201)
    expect(body.name).toBe(name)
    expect(fs.existsSync(path.join(parent, name))).toBe(true)
  })

  it('answers 409 for a name that exists', async () => {
    const parent = dir('create-dup')
    fs.mkdirSync(path.join(parent, 'Taken'))
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name: 'Taken' })
    expect(status).toBe(409)
    expect(body.error).toBe(`Taken already exists in ${parent}`)
    expect(body.code).toBe('exists')
  })

  it('refuses a relative parent with 400 and creates nothing', async () => {
    const { status, body } = await call('POST', '/api/fs/dirs', { parent: 'music', name: 'Album' })
    expect(status).toBe(400)
    expect(body.error).toBe('give an absolute path, not "music"')
    expect(fs.existsSync(path.join(process.cwd(), 'music'))).toBe(false)
  })

  it('answers a missing parent with 404', async () => {
    const parent = path.join(tmp, 'no-such-parent')
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name: 'x' })
    expect(status).toBe(404)
    expect(body.error).toBe(`${parent} does not exist on this machine`)
    expect(body.code).toBe('missing')
  })

  itUnlessRoot('unwritable parent', 'the test process runs as root, which writes every folder')(
    'answers 403 with its message for a parent the board cannot write to',
    async () => {
      const parent = dir('create-readonly')
      fs.chmodSync(parent, 0o555)
      try {
        const { status, body } = await call('POST', '/api/fs/dirs', { parent, name: 'Album' })
        expect(status).toBe(403)
        expect(body.error).toBe(`the board's user cannot write to ${parent}`)
        expect(body.code).toBe('not-writable')
      } finally {
        fs.chmodSync(parent, 0o755)
      }
    },
  )

  it('is human-only: an agent gets 403 and nothing is created', async () => {
    const parent = dir('create-agent')
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name: 'Album' }, 'agent')
    expect(status).toBe(403)
    expect(body.error).toBe('only the human creates folders here')
    expect(fs.existsSync(path.join(parent, 'Album'))).toBe(false)
  })
})

describe('paths the file system cannot answer for are refused with 400, and the board stays up', () => {
  it('refuses a path with a NUL byte to listing and to creation, before touching the file system', async () => {
    const parent = dir('nul-path')
    const withNul = `${parent}\0`
    const listed = await list(`?path=${encodeURIComponent(withNul)}`)
    expect(listed.status).toBe(400)
    expect(listed.body.error).toBe('the path has a character a folder name cannot have')
    expect(listed.body.code).toBe('control-character')
    const made = await call('POST', '/api/fs/dirs', { parent: withNul, name: 'Album' })
    expect(made.status).toBe(400)
    expect(made.body.error).toBe('the path has a character a folder name cannot have')
    expect(made.body.code).toBe('control-character')
    expect(fs.readdirSync(parent)).toEqual([])
  })

  it('keeps control-character for an absolute path that holds a tab', async () => {
    const withTab = `${dir('tab-path')}/music\tx`
    const { status, body } = await list(`?path=${encodeURIComponent(withTab)}`)
    expect(status).toBe(400)
    expect(body.code).toBe('control-character')
  })

  it('answers 400 for a folder that is a symlink loop, to listing and to creation', async () => {
    const parent = dir('loop-links')
    const loop = path.join(parent, 'self')
    fs.symlinkSync(loop, loop)
    try {
      const listed = await list(`?path=${encodeURIComponent(loop)}`)
      expect(listed.status).toBe(400)
      expect(listed.body.error).toBe('this folder is a link that loops back on itself')
      expect(listed.body.code).toBe('loop')
      const made = await call('POST', '/api/fs/dirs', { parent: loop, name: 'Album' })
      expect(made.status).toBe(400)
      expect(made.body.error).toBe('this folder is a link that loops back on itself')
      expect(made.body.code).toBe('loop')
    } finally {
      fs.unlinkSync(loop)
    }
  })

  it('answers 400 for a path whose one name is over the system limit, to listing and to creation', async () => {
    const parent = dir('long-names')
    const long = path.join(parent, 'n'.repeat(4096))
    const listed = await list(`?path=${encodeURIComponent(long)}`)
    expect(listed.status).toBe(400)
    expect(listed.body.error).toBe('the path is too long for this machine')
    expect(listed.body.code).toBe('too-long')
    const made = await call('POST', '/api/fs/dirs', { parent: long, name: 'Album' })
    expect(made.status).toBe(400)
    expect(made.body.error).toBe('the path is too long for this machine')
    expect(made.body.code).toBe('too-long')
  })

  it('answers 400 for a new folder whose full path is over the system limit, and creates nothing', async () => {
    // A parent of 3900 characters exists; with a 255-character name the full path is past the 4096 limit.
    let parent = dir('long-parent')
    while (parent.length < 3900) {
      const segment = Math.min(200, 3900 - parent.length - 1)
      parent = path.join(parent, 'd'.repeat(segment))
      fs.mkdirSync(parent)
    }
    const name = 'n'.repeat(255)
    const { status, body } = await call('POST', '/api/fs/dirs', { parent, name })
    expect(status).toBe(400)
    expect(body.error).toBe('the path is too long for this machine')
    expect(body.code).toBe('too-long')
    expect(fs.readdirSync(parent)).toEqual([])
  })
})

describe('a folder whose name ends in a space is used under its exact path', () => {
  // A folder "x " (trailing space) next to a folder "x": the listing names "x ", so its path must be "x ".
  const root = dir('trailing-space')
  fs.mkdirSync(path.join(root, 'x '), { recursive: true })
  fs.mkdirSync(path.join(root, 'x'), { recursive: true })
  fs.mkdirSync(path.join(root, 'x ', 'inner'))
  fs.mkdirSync(path.join(root, 'x', 'other'))

  it('lists the exact path of the folder with a trailing space, its own entries and not its sibling', async () => {
    const exact = path.join(root, 'x ')
    const { status, body } = await list(`?path=${encodeURIComponent(exact)}`)
    expect(status).toBe(200)
    expect(body.path).toBe(exact)
    expect(names(body)).toEqual(['inner'])
  })

  it('creates a folder in the exact parent with a trailing space, and not in the sibling', async () => {
    const exact = path.join(root, 'x ')
    const { status, body } = await call('POST', '/api/fs/dirs', { parent: exact, name: 'child' })
    expect(status).toBe(201)
    expect(body).toEqual({ name: 'child', path: path.join(exact, 'child'), parent: exact })
    expect(fs.existsSync(path.join(exact, 'child'))).toBe(true)
    expect(fs.existsSync(path.join(root, 'x', 'child'))).toBe(false)
  })
})

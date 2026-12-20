import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { plainText } from '#/lib/markdownPlain'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-folders-'))
process.env.DATA_DIR = tmp

let folders: typeof import('./projectFolders')
let features: typeof import('./features')
let projects: typeof import('./projects')
let workFolder: typeof import('./workFolder')
let dbm: typeof import('#/db')

beforeAll(async () => {
  folders = await import('./projectFolders')
  features = await import('./features')
  projects = await import('./projects')
  workFolder = await import('./workFolder')
  dbm = await import('#/db')
})

const HUMAN = 'enrique'
let made = 0

/** A project with no software kind, and a few real folders on disk for it to list. */
function musicProject(label: string) {
  const n = ++made
  const id = projects.createProject({ name: `${label} ${n}`, kinds: ['music'] }, HUMAN).id
  const dir = (name: string) => {
    const p = path.join(tmp, `${label}-${n}-${name}`)
    fs.mkdirSync(p, { recursive: true })
    return p
  }
  return { id, dir }
}

const listed = (projectId: number) => folders.listFolders(projectId)

const expectHttp = (fn: () => unknown, status: number, message?: RegExp) => {
  try {
    fn()
  } catch (err) {
    expect((err as { status?: number }).status).toBe(status)
    if (message) expect((err as Error).message).toMatch(message)
    return
  }
  throw new Error(`expected a ${status} error`)
}

describe('the line a folder rename leaves', () => {
  it('keeps the new name and path as written, with their marks', () => {
    const p = musicProject('renames line')
    const row = folders.createFolder(p.id, { name: 'Old', path: p.dir('old') }, HUMAN)
    folders.updateFolder(p.id, row.id, { name: '_x_ *final*', path: p.dir('_api') }, HUMAN)
    const line = dbm.db
      .select()
      .from(dbm.schema.activity)
      .where(eq(dbm.schema.activity.refId, row.id))
      .all()
      .map((r) => plainText(r.text))
      .find((x) => x.startsWith('renamed folder'))!
    expect(line).toBe(`renamed folder Old to _x_ *final*; changed folder _x_ *final* to ${p.dir('_api')}`)
  })
})

describe('adding a folder to a project with no software kind', () => {
  it('lists the folder with its name and absolute path, in the order added', () => {
    const p = musicProject('adds')
    const masters = p.dir('masters')
    const first = folders.createFolder(p.id, { name: 'Masters', path: masters }, HUMAN)
    const second = folders.createFolder(p.id, { name: 'Takes', path: p.dir('takes') }, HUMAN)
    expect(first).toMatchObject({ projectId: p.id, name: 'Masters', path: masters })
    expect(listed(p.id).map((f) => [f.name, f.position])).toEqual([
      ['Masters', 0],
      ['Takes', 1],
    ])
    expect(listed(p.id)[1]!.id).toBe(second.id)
  })

  it('trims the name and resolves the path, and logs it under the actor', () => {
    const p = musicProject('trims')
    const dir = p.dir('scores')
    const row = folders.createFolder(p.id, { name: '  Scores  ', path: `${dir}/` }, 'orchestrator')
    expect(row.name).toBe('Scores')
    expect(row.path).toBe(dir)
    const log = dbm.db.select().from(dbm.schema.activity).where(eq(dbm.schema.activity.refId, row.id)).all()
    expect(log.filter((a) => a.refType === 'folder').map((a) => [a.actor, a.projectId])).toContainEqual([
      'orchestrator',
      p.id,
    ])
  })

  it('keeps a path exactly: a folder whose name ends in a space is stored with it, not its sibling', () => {
    const p = musicProject('spaced')
    const spaced = p.dir('x ')
    const sibling = p.dir('x')
    const row = folders.createFolder(p.id, { name: 'Spaced', path: spaced }, HUMAN)
    expect(row.path).toBe(spaced)
    expect(listed(p.id).map((f) => f.path)).toEqual([spaced])
    expect(listed(p.id).map((f) => f.path)).not.toContain(sibling)
  })

  it('refuses a path with a space in front of it as the relative path it is', () => {
    const p = musicProject('leading')
    const dir = p.dir('lead')
    let message = ''
    try {
      folders.createFolder(p.id, { name: 'Lead', path: ` ${dir}` }, HUMAN)
    } catch (err) {
      expect((err as { status?: number }).status).toBe(400)
      message = (err as Error).message
    }
    expect(message).toContain('absolute path')
    expect(message).toContain(`not " ${dir}"`)
    expect(listed(p.id)).toEqual([])
  })

  it('refuses a relative path with 400 and stores nothing', () => {
    const p = musicProject('relative')
    expectHttp(
      () => folders.createFolder(p.id, { name: 'Music', path: 'music' }, HUMAN),
      400,
      /absolute path/,
    )
    expect(listed(p.id)).toEqual([])
  })

  it('refuses a path that does not exist, or a file, with 400 naming the path, and stores nothing', () => {
    const p = musicProject('missing')
    const missing = path.join(tmp, 'no-such-folder-here')
    expectHttp(
      () => folders.createFolder(p.id, { name: 'Gone', path: missing }, HUMAN),
      400,
      /no-such-folder-here/,
    )
    const file = path.join(p.dir('x'), 'take.wav')
    fs.writeFileSync(file, 'x')
    expectHttp(() => folders.createFolder(p.id, { name: 'File', path: file }, HUMAN), 400, /is not a folder/)
    expect(listed(p.id)).toEqual([])
  })

  it('requires a name of 1 to 80 characters, on one line', () => {
    const p = musicProject('names')
    expectHttp(
      () => folders.createFolder(p.id, { name: '   ', path: p.dir('a') }, HUMAN),
      400,
      /give the folder a name/,
    )
    expectHttp(() => folders.createFolder(p.id, { name: 'x'.repeat(81), path: p.dir('b') }, HUMAN), 400)
    expectHttp(() => folders.createFolder(p.id, { name: 'two\nlines', path: p.dir('c') }, HUMAN), 400)
    expect(folders.createFolder(p.id, { name: 'x'.repeat(80), path: p.dir('d') }, HUMAN).name).toHaveLength(
      80,
    )
  })

  it('counts a name by its characters, so 80 emoji are accepted and 81 are refused', () => {
    const p = musicProject('emoji-names')
    const eighty = '\u{1F3B5}'.repeat(80)
    expect(folders.createFolder(p.id, { name: eighty, path: p.dir('e') }, HUMAN).name).toBe(eighty)
    expectHttp(
      () => folders.createFolder(p.id, { name: '\u{1F3B5}'.repeat(81), path: p.dir('f') }, HUMAN),
      400,
      /give the folder a name/,
    )
  })

  it('refuses a name the project has already, in any casing, with 409 (another project may use it)', () => {
    const p = musicProject('dupe-name')
    const other = musicProject('dupe-name-other')
    folders.createFolder(p.id, { name: 'Masters', path: p.dir('one') }, HUMAN)
    expectHttp(
      () => folders.createFolder(p.id, { name: 'masters', path: p.dir('two') }, HUMAN),
      409,
      /Masters/,
    )
    expect(listed(p.id)).toHaveLength(1)
    expect(folders.createFolder(other.id, { name: 'Masters', path: other.dir('one') }, HUMAN).name).toBe(
      'Masters',
    )
  })

  it('compares paths by their resolved form, where a backslash on POSIX is a name character, not a separator', () => {
    expect(folders.listKey('/a/x\\y', 'linux')).not.toBe(folders.listKey('/a/x/y', 'linux'))
    expect(folders.listKey('/a/x/y/', 'linux')).toBe(folders.listKey('/a/x/y', 'linux'))
    expect(folders.listKey('C:\\Scores\\', 'win32')).toBe(folders.listKey('c:/scores', 'win32'))
  })

  it('takes a Windows junction to a listed folder as that folder, by the resolved real path (win32 branch)', () => {
    // No Windows machine here: the file system's answer for the junction is stood in for, and the win32
    // comparison code under test runs unchanged.
    const real = 'C:\\Scores'
    const native = vi.spyOn(fs.realpathSync, 'native').mockImplementation((p) => {
      if (String(p).toLowerCase() === 'c:\\links\\alias') return real
      const err = new Error(`ENOENT: ${String(p)}`) as NodeJS.ErrnoException
      err.code = 'ENOENT'
      throw err
    })
    try {
      expect(folders.listKey('C:\\links\\alias\\', 'win32')).toBe(folders.listKey(real, 'win32'))
      expect(folders.listKey('C:\\links\\alias\\Sub', 'win32')).toBe(
        folders.listKey('C:\\Scores\\sub', 'win32'),
      )
      expect(folders.listKey('C:\\links\\alias\\Sub', 'win32')).toBe(
        folders.listKey('c:/scores/SUB', 'win32'),
      )
      expect(folders.listKey('C:\\Other', 'win32')).not.toBe(folders.listKey(real, 'win32'))
    } finally {
      native.mockRestore()
    }
  })

  it('lists a folder whose path holds a backslash as another folder of a POSIX machine', () => {
    if (process.platform === 'win32') return
    const p = musicProject('backslash')
    const base = p.dir('base')
    fs.mkdirSync(path.join(base, 'x', 'y'), { recursive: true })
    fs.mkdirSync(path.join(base, 'x\\y'))
    folders.createFolder(p.id, { name: 'Slash', path: path.join(base, 'x', 'y') }, HUMAN)
    const back = folders.createFolder(p.id, { name: 'Back', path: path.join(base, 'x\\y') }, HUMAN)
    expect(listed(p.id).map((f) => f.name)).toEqual(['Slash', 'Back'])
    expect(listed(p.id)[1]!.id).toBe(back.id)
  })

  it('refuses a folder the project lists already, after trailing-slash normalising, with 400', () => {
    const p = musicProject('dupe-path')
    const other = musicProject('dupe-path-other')
    const dir = p.dir('scores')
    folders.createFolder(p.id, { name: 'Scores', path: dir }, HUMAN)
    expectHttp(
      () => folders.createFolder(p.id, { name: 'Again', path: `${dir}/` }, HUMAN),
      400,
      /already folder/,
    )
    expect(listed(p.id)).toHaveLength(1)
    expect(folders.createFolder(other.id, { name: 'Scores', path: dir }, HUMAN).path).toBe(dir)
  })

  it('refuses a symbolic link to a folder the project lists already, as the same folder, with 400', () => {
    if (process.platform === 'win32') return
    const p = musicProject('dupe-link')
    const real = p.dir('real')
    folders.createFolder(p.id, { name: 'Real', path: real }, HUMAN)
    const link = path.join(tmp, `dupe-link-${made}-alias`)
    fs.symlinkSync(real, link, 'dir')
    expectHttp(() => folders.createFolder(p.id, { name: 'Alias', path: link }, HUMAN), 400, /already folder/)
    expect(listed(p.id)).toHaveLength(1)
  })

  it('resolves a path that does not exist yet by its nearest existing folder, without a crash', () => {
    if (process.platform === 'win32') return
    const p = musicProject('key-missing')
    const real = p.dir('real')
    const link = path.join(tmp, `key-missing-${made}-alias`)
    fs.symlinkSync(real, link, 'dir')
    expect(folders.listKey(path.join(link, 'not', 'yet'), 'linux')).toBe(
      path.posix.join(fs.realpathSync.native(real), 'not', 'yet'),
    )
    expect(folders.listKey(path.join(tmp, 'nowhere', 'at', 'all'), 'linux')).toBe(
      path.posix.join(fs.realpathSync.native(tmp), 'nowhere', 'at', 'all'),
    )
  })
})

describe('changing a folder', () => {
  it('renames it and changes its path, and the change is what the list shows', () => {
    const p = musicProject('change')
    const row = folders.createFolder(p.id, { name: 'Old', path: p.dir('old') }, HUMAN)
    const moved = p.dir('new')
    const updated = folders.updateFolder(p.id, row.id, { name: 'Writing', path: moved }, HUMAN)
    expect(updated).toMatchObject({ id: row.id, name: 'Writing', path: moved })
    expect(listed(p.id)).toEqual([{ id: row.id, name: 'Writing', path: moved, position: 0 }])
  })

  it('changes only what is given, and keeps the name when only the path changes', () => {
    const p = musicProject('partial')
    const row = folders.createFolder(p.id, { name: 'Keep', path: p.dir('a') }, HUMAN)
    const moved = p.dir('b')
    expect(folders.updateFolder(p.id, row.id, { path: moved }, HUMAN)).toMatchObject({
      name: 'Keep',
      path: moved,
    })
    expectHttp(() => folders.updateFolder(p.id, row.id, {}, HUMAN), 400)
  })

  it('checks a new path and name as an add does, and keeps the folder as it was when refused', () => {
    const p = musicProject('change-check')
    const one = folders.createFolder(p.id, { name: 'One', path: p.dir('one') }, HUMAN)
    const two = folders.createFolder(p.id, { name: 'Two', path: p.dir('two') }, HUMAN)
    expectHttp(() => folders.updateFolder(p.id, one.id, { path: 'relative' }, HUMAN), 400, /absolute path/)
    expectHttp(() => folders.updateFolder(p.id, one.id, { path: path.join(tmp, 'nothing-here') }, HUMAN), 400)
    expectHttp(() => folders.updateFolder(p.id, one.id, { name: 'two' }, HUMAN), 409)
    expectHttp(
      () => folders.updateFolder(p.id, two.id, { path: `${p.dir('one')}/` }, HUMAN),
      400,
      /already folder/,
    )
    expect(listed(p.id).map((f) => f.name)).toEqual(['One', 'Two'])
  })

  it('keeps the folder name and path when the new name and path are its own', () => {
    const p = musicProject('same')
    const row = folders.createFolder(p.id, { name: 'Same', path: p.dir('s') }, HUMAN)
    expect(folders.updateFolder(p.id, row.id, { name: 'Same', path: row.path }, HUMAN)).toEqual(
      expect.objectContaining({ id: row.id, name: 'Same', path: row.path }),
    )
  })
})

describe('removing a folder', () => {
  it('takes it off the list, and the project and its tickets stay as they were', () => {
    const p = musicProject('remove')
    const keep = folders.createFolder(p.id, { name: 'Keep', path: p.dir('keep') }, HUMAN)
    const gone = folders.createFolder(p.id, { name: 'Gone', path: p.dir('gone') }, HUMAN)
    const ticket = features.createTicket(p.id, { title: 'a recording', folderId: gone.id }, HUMAN)
    folders.deleteFolder(p.id, gone.id, HUMAN)
    expect(listed(p.id).map((f) => f.id)).toEqual([keep.id])
    expect(features.getTicket(ticket.id)).toMatchObject({
      title: 'a recording',
      projectId: p.id,
      folderId: null,
    })
  })

  it("clears the folder of every ticket that named it, and leaves the other tickets' folders", () => {
    const p = musicProject('clears')
    const gone = folders.createFolder(p.id, { name: 'Gone', path: p.dir('gone') }, HUMAN)
    const kept = folders.createFolder(p.id, { name: 'Kept', path: p.dir('kept') }, HUMAN)
    const a = features.createTicket(p.id, { title: 'a', folderId: gone.id }, HUMAN)
    const b = features.createTicket(p.id, { title: 'b', folderId: gone.id }, HUMAN)
    const c = features.createTicket(p.id, { title: 'c', folderId: kept.id }, HUMAN)
    folders.deleteFolder(p.id, gone.id, HUMAN)
    expect(features.getTicket(a.id).folderId).toBeNull()
    expect(features.getTicket(b.id).folderId).toBeNull()
    expect(features.getTicket(c.id).folderId).toBe(kept.id)
  })

  it("is 404 for another project's folder, and removes nothing", () => {
    const p = musicProject('remove-own')
    const other = musicProject('remove-other')
    const row = folders.createFolder(other.id, { name: 'Theirs', path: other.dir('theirs') }, HUMAN)
    expectHttp(() => folders.deleteFolder(p.id, row.id, HUMAN), 404, /folder not found/)
    expect(listed(other.id).map((f) => f.id)).toEqual([row.id])
  })
})

describe('a folder belongs to its project', () => {
  it("is 404 for another project's folder on change and on remove, whichever project id is given", () => {
    const a = musicProject('own-a')
    const b = musicProject('own-b')
    const row = folders.createFolder(a.id, { name: 'A only', path: a.dir('only') }, HUMAN)
    expectHttp(() => folders.updateFolder(b.id, row.id, { name: 'Stolen' }, HUMAN), 404)
    expectHttp(() => folders.deleteFolder(b.id, row.id, HUMAN), 404)
    expect(listed(a.id)).toEqual([expect.objectContaining({ id: row.id, name: 'A only' })])
    expect(listed(b.id)).toEqual([])
  })

  it("is 404 for another project's folder even when that project has a software kind, and the software rule holds through its own", () => {
    const a = musicProject('own-soft-a')
    const b = musicProject('own-soft-b')
    const row = folders.createFolder(a.id, { name: 'Shared name', path: a.dir('only') }, HUMAN)
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['software'] })
      .where(eq(dbm.schema.projects.id, b.id))
      .run()
    expectHttp(() => folders.updateFolder(b.id, row.id, { name: 'Stolen' }, HUMAN), 404, /folder not found/)
    expectHttp(() => folders.deleteFolder(b.id, row.id, HUMAN), 404, /folder not found/)
    expect(listed(a.id)).toEqual([expect.objectContaining({ id: row.id, name: 'Shared name' })])
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['software'] })
      .where(eq(dbm.schema.projects.id, a.id))
      .run()
    expectHttp(() => folders.updateFolder(a.id, row.id, { name: 'Renamed' }, HUMAN), 400, /software kind/)
    expectHttp(() => folders.deleteFolder(a.id, row.id, HUMAN), 400, /software kind/)
  })
})

describe('a project whose kind switches to software', () => {
  it('keeps its folders, refuses to change or remove them, and shows no ticket folder until its kind is back', () => {
    const p = musicProject('switched')
    const row = folders.createFolder(p.id, { name: 'Scores', path: p.dir('scores') }, HUMAN)
    const ticket = features.createTicket(p.id, { title: 'engrave', folderId: row.id }, HUMAN)
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['software'] })
      .where(eq(dbm.schema.projects.id, p.id))
      .run()
    expectHttp(() => folders.updateFolder(p.id, row.id, { name: 'Renamed' }, HUMAN), 400, /software kind/)
    expectHttp(() => folders.deleteFolder(p.id, row.id, HUMAN), 400, /software kind/)
    expect(listed(p.id)).toEqual([expect.objectContaining({ id: row.id, name: 'Scores' })])
    expect(features.getTicketFull(ticket.id).folder).toBeNull()
    expect(features.getTicketFull(ticket.id).folderId).toBeNull()
    expect(features.listTickets(p.id).find((t) => t.id === ticket.id)!.folderId).toBeNull()
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['music'] })
      .where(eq(dbm.schema.projects.id, p.id))
      .run()
    expect(features.getTicketFull(ticket.id).folder).toEqual({ id: row.id, name: 'Scores', path: row.path })
    expect(features.getTicketFull(ticket.id).folderId).toBe(row.id)
    expect(features.listTickets(p.id).find((t) => t.id === ticket.id)!.folderId).toBe(row.id)
  })

  it('answers a ticket update with no folder while its kind is software, as the reads do, and with it again after the switch back', () => {
    const p = musicProject('switched-patch')
    const row = folders.createFolder(p.id, { name: 'Stems', path: p.dir('stems') }, HUMAN)
    const ticket = features.createTicket(p.id, { title: 'mix stems', folderId: row.id }, HUMAN)
    const setKinds = (kinds: Array<'music' | 'software'>) =>
      dbm.db.update(dbm.schema.projects).set({ kinds }).where(eq(dbm.schema.projects.id, p.id)).run()
    setKinds(['software'])
    const patched = features.updateTicket(ticket.id, { title: 'mix all stems' }, HUMAN)
    expect(patched.folderId).toBeNull()
    expect(patched.folder).toBeNull()
    expect(features.getTicketFull(ticket.id).folderId).toBeNull()
    expect(features.getTicketFull(ticket.id).folder).toBeNull()
    setKinds(['music'])
    const back = features.updateTicket(ticket.id, { title: 'mix every stem' }, HUMAN)
    expect(back.folderId).toBe(row.id)
    expect(back.folder).toEqual({ id: row.id, name: 'Stems', path: row.path })
  })

  it('answers every ticket write with no folder while its kind is software, and with it again after the switch back', () => {
    const p = musicProject('switched-writes')
    const row = folders.createFolder(p.id, { name: 'Mixes', path: p.dir('mixes') }, HUMAN)
    const moving = features.createTicket(p.id, { title: 'bounce mix', folderId: row.id }, HUMAN)
    const archived = features.createTicket(p.id, { title: 'old mix', folderId: row.id }, HUMAN)
    const setKinds = (kinds: Array<'music' | 'software'>) =>
      dbm.db.update(dbm.schema.projects).set({ kinds }).where(eq(dbm.schema.projects.id, p.id)).run()
    const expectNoFolder = (t: { folderId: number | null; folder: unknown }) => {
      expect(t.folderId).toBeNull()
      expect(t.folder).toBeNull()
    }
    const expectFolder = (t: { folderId: number | null; folder: unknown }) => {
      expect(t.folderId).toBe(row.id)
      expect(t.folder).toEqual({ id: row.id, name: 'Mixes', path: row.path })
    }
    const writes = (expectShown: (t: { folderId: number | null; folder: unknown }) => void) => {
      expectShown(features.updateTicket(moving.id, { title: 'bounce mix v2' }, HUMAN))
      expectShown(features.updateTicket(moving.id, {}, HUMAN))
      expectShown(features.placeTicket(moving.id, 1, HUMAN))
      expectShown(features.claimTicket(moving.id, HUMAN, { agent: false }))
      expectShown(features.restoreTicket(archived.id, HUMAN))
      expectShown(features.archiveTicket(archived.id, HUMAN))
    }
    setKinds(['software'])
    features.updateTicket(archived.id, { status: 'done' }, HUMAN)
    expect(features.getTicketFull(moving.id).folderId).toBeNull()
    expect(features.getTicketFull(moving.id).folder).toBeNull()
    writes(expectNoFolder)
    expect(features.getTicket(moving.id).folderId).toBe(row.id)
    expect(features.getTicket(archived.id).folderId).toBe(row.id)
    setKinds(['music'])
    writes(expectFolder)
    expect(features.getTicketFull(moving.id).folder).toEqual({ id: row.id, name: 'Mixes', path: row.path })
  })

  it('refuses a folder on a ticket of it with 400, accepts null, and writes no folder for a lane that inherits one', () => {
    const p = musicProject('switched-tickets')
    const row = folders.createFolder(p.id, { name: 'Takes', path: p.dir('takes') }, HUMAN)
    const named = features.createTicket(p.id, { title: 'take one', folderId: row.id }, HUMAN)
    dbm.db
      .update(dbm.schema.projects)
      .set({ kinds: ['software'] })
      .where(eq(dbm.schema.projects.id, p.id))
      .run()
    dbm.db
      .insert(dbm.schema.repos)
      .values({ projectId: p.id, name: 'code', repoPath: p.dir('code') })
      .run()
    expectHttp(() => features.updateTicket(named.id, { folderId: row.id }, HUMAN), 400, /software kind/)
    expectHttp(() => features.createTicket(p.id, { title: 'take two', folderId: row.id }, HUMAN), 400)
    expect(features.getTicket(named.id).folderId).toBe(row.id)
    features.updateTicket(named.id, { folderId: null }, HUMAN)
    expect(features.getTicket(named.id).folderId).toBeNull()
    const lane = features.createTicket(p.id, { title: 'take lane', parentId: named.id }, HUMAN)
    expect(lane.folderId).toBeNull()
  })
})

describe('a lane and its parent folder', () => {
  it("takes its parent's folder when it names none, and an explicit folderId wins", () => {
    const p = musicProject('lanes')
    const parentFolder = folders.createFolder(p.id, { name: 'Parent', path: p.dir('parent') }, HUMAN)
    const otherFolder = folders.createFolder(p.id, { name: 'Other', path: p.dir('other') }, HUMAN)
    const parent = features.createTicket(p.id, { title: 'album', folderId: parentFolder.id }, HUMAN)
    const inherits = features.createTicket(p.id, { title: 'side', parentId: parent.id }, HUMAN)
    expect(inherits.folderId).toBe(parentFolder.id)
    const explicit = features.createTicket(
      p.id,
      { title: 'elsewhere', parentId: parent.id, folderId: otherFolder.id },
      HUMAN,
    )
    expect(explicit.folderId).toBe(otherFolder.id)
    const none = features.createTicket(p.id, { title: 'none', parentId: parent.id, folderId: null }, HUMAN)
    expect(none.folderId).toBeNull()
  })
})

describe('what a project reads about its folders', () => {
  it('lists its folders in get_project (getProjectFull), with the first one as its workFolder', () => {
    const p = musicProject('read')
    const first = p.dir('first')
    folders.createFolder(p.id, { name: 'First', path: first }, HUMAN)
    const second = p.dir('second')
    folders.createFolder(p.id, { name: 'Second', path: second }, HUMAN)
    const full = projects.getProjectFull(p.id, true)
    expect(full.folders).toEqual([
      { id: expect.any(Number), name: 'First', path: first, position: 0 },
      { id: expect.any(Number), name: 'Second', path: second, position: 1 },
    ])
    expect(full.workFolder).toBe(first)
  })

  it('keeps the managed work folder as workFolder while the project has no folder', () => {
    const p = musicProject('managed')
    const full = projects.getProjectFull(p.id)
    expect(full.folders).toEqual([])
    expect(full.workFolder).toBe(workFolder.projectWorkFolder(p.id))
    expect(fs.existsSync(full.workFolder!)).toBe(true)
  })

  it('a software project has no folders, no workFolder, and cannot add one', () => {
    const id = projects.createProject({ name: `software folders ${++made}`, kinds: ['software'] }, HUMAN).id
    const full = projects.getProjectFull(id)
    expect(full.folders).toEqual([])
    expect(full.workFolder).toBeNull()
    const dir = path.join(tmp, `software-${made}`)
    fs.mkdirSync(dir)
    expectHttp(() => folders.createFolder(id, { name: 'Code', path: dir }, HUMAN), 400, /software kind/)
    expect(listed(id)).toEqual([])
  })
})

describe('the folder a ticket names', () => {
  it("is the project's own folder, and a folder of another project is a 400 that writes nothing", () => {
    const p = musicProject('ticket-own')
    const other = musicProject('ticket-other')
    const mine = folders.createFolder(p.id, { name: 'Mine', path: p.dir('mine') }, HUMAN)
    const theirs = folders.createFolder(other.id, { name: 'Theirs', path: other.dir('theirs') }, HUMAN)
    expectHttp(() => features.createTicket(p.id, { title: 'wrong', folderId: theirs.id }, HUMAN), 400)
    const titles = dbm.db
      .select()
      .from(dbm.schema.tickets)
      .where(eq(dbm.schema.tickets.projectId, p.id))
      .all()
    expect(titles.map((t) => t.title)).not.toContain('wrong')
    const ticket = features.createTicket(p.id, { title: 'right', folderId: mine.id }, HUMAN)
    expectHttp(() => features.updateTicket(ticket.id, { folderId: theirs.id }, HUMAN), 400)
    expect(features.getTicket(ticket.id).folderId).toBe(mine.id)
  })

  it('is shown by get_ticket with its name and path, and cleared by a null update', () => {
    const p = musicProject('ticket-view')
    const row = folders.createFolder(p.id, { name: 'Masters', path: p.dir('masters') }, HUMAN)
    const ticket = features.createTicket(p.id, { title: 'mix it', folderId: row.id }, HUMAN)
    expect(features.getTicketFull(ticket.id).folder).toEqual({ id: row.id, name: 'Masters', path: row.path })
    features.updateTicket(ticket.id, { folderId: null }, HUMAN)
    expect(features.getTicketFull(ticket.id).folder).toBeNull()
    expect(features.getTicketFull(ticket.id).folderId).toBeNull()
  })
})

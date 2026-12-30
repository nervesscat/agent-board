import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-project-kind-words-'))

let createProject: typeof import('./projects').createProject
beforeAll(async () => {
  await import('#/db')
  ;({ createProject } = await import('./projects'))
})

describe('a new project is offered the tags of its lead kind', () => {
  it('software gets the built-in tags, Bug included', () => {
    const p = createProject({ name: 'software project' }, 'tester')
    expect(p.tagSuggestions).toEqual(['Bug', 'UI', 'Implementation', 'Report'])
  })

  it('a project whose lead is another kind is offered its own fault word in place of Bug', () => {
    const p = createProject(
      { name: 'music project', kinds: ['music', 'software'], principalKind: 'music' },
      'tester',
    )
    expect(p.tagSuggestions).toEqual(['Revision', 'UI', 'Implementation', 'Report'])
  })

  it('the lead decides, not the other kinds: a software secondary keeps the lead’s tags', () => {
    const p = createProject(
      { name: 'lawyer lead', kinds: ['software', 'lawyer'], principalKind: 'lawyer' },
      'tester',
    )
    expect(p.principalKind).toBe('lawyer')
    expect(p.tagSuggestions).toEqual(['Issue', 'UI', 'Implementation', 'Report'])
  })

  it('a project with no code is offered no word of a program', () => {
    const p = createProject({ name: 'an album', kinds: ['music'] }, 'tester')
    expect(p.tagSuggestions).toEqual(['Revision', 'Report'])
  })
})

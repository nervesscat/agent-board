import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-branch-'))

let branchPreview: typeof import('./branchPreview')
beforeAll(async () => {
  branchPreview = await import('./branchPreview')
})

describe('the folder of a branch preview', () => {
  it('gives two branches with no Latin letters a folder each', () => {
    const { branchSlug, previewWorktreePath } = branchPreview
    expect(branchSlug('修复')).not.toBe(branchSlug('登录'))
    expect(branchSlug('修复')).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(previewWorktreePath('/code/app', '修复')).not.toBe(previewWorktreePath('/code/app', '登录'))
  })

  it('keeps the plain name of a branch made of Latin letters, digits and dashes', () => {
    expect(branchPreview.branchSlug('feat/login')).toBe('feat-login')
    expect(branchPreview.previewWorktreePath('/code/app', 'feat/login')).toBe('/code/app-preview-feat-login')
  })

  it('tells apart two non-Latin branches that share their Latin part', () => {
    expect(branchPreview.branchSlug('fix-修复')).not.toBe(branchPreview.branchSlug('fix-登录'))
  })
})

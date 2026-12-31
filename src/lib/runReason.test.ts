import { afterEach, describe, expect, it } from 'vitest'

import { shared } from '#/i18n'
import { escapeMarkdown, plainText } from '#/lib/markdownPlain'
import { buildingWords, failedReason, previewNote, stoppedLine, worktreeProblem } from './runReason'

afterEach(async () => {
  await shared.changeLanguage('en')
})

it('says why a run stopped or failed in the language shown, and keeps a reason it does not know', async () => {
  const t = shared.t
  expect(stoppedLine('stopped by mara', t)).toBe('Stopped by mara')
  expect(stoppedLine('its ticket was closed', t)).toBe('Stopped: its ticket was closed')
  expect(failedReason('pnpm build failed (exit 2)', t)).toBe('pnpm build failed (exit 2)')
  await shared.changeLanguage('de')
  expect(stoppedLine('stopped when the board restarted', t)).toBe('Beim Neustart des Boards gestoppt')
  expect(failedReason('the server exited (exit 1)', t)).toBe('Hat sich selbst beendet (Exit 1)')
  expect(failedReason('the job exited (exit 3)', t)).toBe('Hat sich selbst beendet (Exit 3)')
  expect(failedReason('the server did not answer within 60s', t)).toBe('Keine Antwort nach 60 s')
})

describe('worktreeProblem', () => {
  const t = shared.t
  it('says a folder that is gone in plain words, and any other reason as the board gives it', () => {
    expect(worktreeProblem('/work/shop does not exist on this machine', t)).toBe(
      "The worktree's folder is gone: /work/shop",
    )
    expect(worktreeProblem("the repo's checkout /work/shop does not exist on this machine", t)).toBe(
      "The worktree cannot be used: the repo's checkout /work/shop does not exist on this machine.",
    )
  })

  it('has nothing to say of a workspace with no folder: there is no worktree yet', () => {
    expect(worktreeProblem('the workspace has no local path', t)).toBeNull()
    expect(worktreeProblem(null, t)).toBeNull()
  })
})

it('says what a run on its way does, each thing once', () => {
  const t = shared.t
  expect(buildingWords(null, t)).toBe('Building')
  expect(buildingWords('install', t)).toBe('Building · installing dependencies')
  expect(buildingWords('build', t)).toBe('Building')
  expect(buildingWords('copy', t)).toBe('Building · copying the live data')
  expect(buildingWords('server', t)).toBe('Starting')
})

it('says a preview’s mark in the words of its run, once, with the run’s name when it is not the default', () => {
  const t = shared.t
  expect(previewNote('building', t)).toBe('Building')
  expect(previewNote('stopped: stopped by mara', t)).toBe('Stopped by mara')
  expect(previewNote('Storybook building', t)).toBe('Storybook: Building')
  expect(plainText(previewNote('running http://127.0.0.1:47101', t))).toBe('Running: http://127.0.0.1:47101')
  expect(plainText(previewNote(escapeMarkdown('failed: the server exited (exit 1)'), t))).toBe(
    'Failed: It ended by itself (exit 1)',
  )
  expect(previewNote('opened by an old board', t)).toBe('opened by an old board')
})

import type { TFunction } from 'i18next'

import type { RunState } from '#/lib/api'
import { escapeMarkdown, plainText } from '#/lib/markdownPlain'

/**
 * Why a run stopped or failed, in the reader's language: the board keeps the reason as one English line
 * (src/server/runs.ts). One it does not know stays as it came, such as the last word of a build command.
 */
function known(reason: string, t: TFunction): string | null {
  if (reason === 'stopped when the board restarted') return t('runReason.restarted')
  const by = /^stopped by (.+)$/.exec(reason)
  if (by) return t('runReason.by', { name: by[1] })
  const exited = /^the (?:server|job) exited \(exit (\d+)\)$/.exec(reason)
  if (exited) return t('runReason.exited', { code: exited[1] })
  const silent = /^the server did not answer within (\d+)s$/.exec(reason)
  return silent ? t('runReason.silent', { count: Number(silent[1]) }) : null
}

/** What a failed run says went wrong: "It ended by itself (exit 1)". */
export const failedReason = (reason: string, t: TFunction): string => known(reason, t) ?? reason

/** The whole line of a stopped run: "Stopped by Mara", "Stopped: its ticket was closed". */
export const stoppedLine = (reason: string, t: TFunction): string =>
  known(reason, t) ?? t('previews.stoppedReason', { reason })

/**
 * Why a ticket's worktree cannot run anything, as its Runs card says it, from the board's one English line
 * (`worktreeTarget`, src/server/runs.ts). Null for a workspace an agent added with no folder: there is no
 * worktree yet, which the card says in its own words.
 */
export function worktreeProblem(reason: string | null, t: TFunction): string | null {
  if (!reason || reason === 'the workspace has no local path') return null
  const gone = /^(?!the repo's checkout )(.+) does not exist on this machine$/.exec(reason)
  return gone ? t('runsCard.worktreeGone', { path: gone[1] }) : t('runsCard.badWorktree', { reason })
}

const STEP = {
  install: 'runsCard.step.install',
  copy: 'runsCard.step.copy',
} as const

/** What a run that is on its way does now, the same on its ticket and on Previews: "Building · installing dependencies". */
export function buildingWords(step: RunState['step'], t: TFunction): string {
  if (step === 'server') return t('runsCard.status.starting')
  if (step === 'install' || step === 'copy') return t('runsCard.status.buildingStep', { step: t(STEP[step]) })
  return t('runsCard.status.building')
}

/** A preview's mark on a ticket's timeline: its run's name when it is another than the default, and what happened. */
const PREVIEW_NOTE = /^(?:(.+?) )?(?:(building)|running (\S+)|failed: (.+)|stopped: (.+))$/s

/**
 * What a preview's mark says, in the reader's language and in the words of the run itself: the board keeps the note as
 * one English line, escaped (`notePreview`, src/server/runs.ts). A note it does not know stays as it came.
 */
export function previewNote(note: string, t: TFunction): string {
  const found = PREVIEW_NOTE.exec(plainText(note))
  if (!found) return note
  const [, name, building, url, failed, stopped] = found
  const said = building
    ? t('runsCard.status.building')
    : url
      ? `${t('runsCard.status.running')}: ${url}`
      : failed
        ? t('previews.failed', { reason: failedReason(failed, t) })
        : stoppedLine(stopped!, t)
  return escapeMarkdown(name ? `${name}: ${said}` : said)
}

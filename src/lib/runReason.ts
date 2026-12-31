import type { TFunction } from 'i18next'

import type { RunState } from '#/lib/api'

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

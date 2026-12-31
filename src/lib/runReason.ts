import type { TFunction } from 'i18next'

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

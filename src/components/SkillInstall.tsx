import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Download, RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { FoldSummary } from '#/components/FoldSummary'
import { WholePath } from '#/components/PathText'
import { TitleCount } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { ApiError, errorMessage, post } from '#/lib/api'
import type { AgentClient } from '#/lib/constants'
import type { InstallResult } from '#/server/agents'

/** The short-lived credential an install line carries, as the mint answers it. */
export interface SkillToken {
  token: string
  expiresAt: string
}

/**
 * The download credential the install lines carry: minted when the first one is copied, and reused by every
 * line and copy on the page until it expires or the page is left (a later copy mints a new one). Nothing is
 * made on load.
 */
export function useSkillToken() {
  const [made, setMade] = useState<SkillToken | null>(null)
  // The same, for a copy pressed before the page has re-rendered with the answer.
  const current = useRef<SkillToken | null>(null)
  const inFlight = useRef<Promise<SkillToken> | null>(null)
  const mint = useMutation({
    mutationFn: () => post<SkillToken>('/api/agent-setup/skill-token'),
    onSuccess: (token) => {
      current.current = token
      setMade(token)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const { mutateAsync } = mint
  /**
   * The text of one install line to put on the clipboard, built with this page's credential, which the
   * first copy mints and a copy after it expired mints again: null when it could not be had, and nothing
   * is copied.
   */
  const copyLine = async (build: (token: string) => string): Promise<string | null> => {
    // An `expiresAt` at or before now is no credential to copy: the board refuses it, so a new one is made.
    if (current.current && Date.parse(current.current.expiresAt) > Date.now())
      return build(current.current.token)
    try {
      inFlight.current ??= mutateAsync().finally(() => {
        inFlight.current = null
      })
      return build((await inFlight.current).token)
    } catch {
      return null
    }
  }
  return { made, copyLine }
}

/** The text of each kind's result: its success, its failure and the name of the failure's box. */
const MESSAGES = {
  skill: {
    install: 'skills.install',
    update: 'skills.update',
    installed: 'skills.installedBoardAria',
    failed: 'skills.failedBoard',
    failedAria: 'skills.failedBoardAria',
  },
  'review-skills': {
    install: 'skills.installAll',
    update: 'skills.updateAll',
    installed: 'skills.installedReviewAria',
    failed: 'skills.failedReview',
    failedAria: 'skills.failedReviewAria',
  },
  all: {
    install: 'skills.installAll',
    update: 'skills.updateAll',
    installed: 'skills.installedAllAria',
    failed: 'skills.failedAll',
    failedAria: 'skills.failedAllAria',
  },
} as const

/**
 * Installs a skill on the board's machine, where the board runs: the board skill for `client` under the home
 * the board runs as, or the review bundle into CLAUDE_HOME, or `all` of them at once (the board skill, the
 * session skill and the review bundle, `client` needed). `installed` says whether a copy is there
 * already (the review skills' status), so the button reads Install or Update; a press of the
 * board skill's own flips it after the first success. Its card says it is done, with where each file went and what
 * changed folded under it, or why it could not and how to try again.
 */
export function SkillInstallButton({
  kind,
  client,
  installed = false,
  tailnet = false,
  onDone,
  onPendingChange,
}: {
  kind: 'skill' | 'review-skills' | 'all'
  /** The CLI whose board skill is written: needed for `kind: 'skill'` and `'all'`. */
  client?: AgentClient
  /** Write the board skill naming the board's tailnet address rather than its own (the page's switch). */
  tailnet?: boolean
  /** Whether the copy is there already, as the page reads it: Update skill rather than Install skill. */
  installed?: boolean
  /** Called once an answer came back, so the page reads what is installed again. */
  onDone?: () => void
  /** Told when its install starts and ends (and that it ends when the button goes away), so the page holds still meanwhile. */
  onPendingChange?: (pending: boolean) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [result, setResult] = useState<InstallResult | null>(null)
  const [failure, setFailure] = useState<{ message: string; status: number } | null>(null)
  const [pressed, setPressed] = useState(false)
  // A second press before the first answer comes back is not a second install.
  const pressing = useRef(false)
  const answerBox = useRef<HTMLDivElement>(null)
  const keys = MESSAGES[kind]
  const press = () => {
    if (pressing.current) return
    pressing.current = true
    install.mutate(undefined, { onSettled: () => (pressing.current = false) })
  }
  const install = useMutation({
    mutationFn: () => post<InstallResult>('/api/agent-setup/skill/install', { client, kind, tailnet }),
    onMutate: () => setFailure(null),
    onSuccess: (r) => {
      // The board skill's install writes the golden rules skill too, a review skills file in ~/.claude.
      if (kind === 'skill') qc.invalidateQueries({ queryKey: ['review-skills-status'] })
      setResult(r)
      setPressed(true)
      // The review skills' status is what tells Install from Update: read it again.
      if (kind !== 'skill') qc.invalidateQueries({ queryKey: ['review-skills-status'] })
      onDone?.()
    },
    onError: (err) => {
      setResult(null)
      setFailure({
        message: errorMessage(err),
        status: err instanceof ApiError ? err.status : 0,
      })
    },
  })
  // An answer takes the focus, so a keyboard user hears it and goes on from it (as the Connect answer does).
  useEffect(() => {
    if (result || failure) answerBox.current?.focus()
  }, [result, failure])
  // Reported once per pending period: the cleanup ends it (when the answer comes, or the button goes away).
  useEffect(() => {
    if (!install.isPending) return
    onPendingChange?.(true)
    return () => onPendingChange?.(false)
  }, [install.isPending, onPendingChange])
  return (
    <div className="space-y-2">
      <Button variant="outline" size="sm" disabled={install.isPending} onClick={press}>
        <Download data-icon="inline-start" /> {t(installed || pressed ? keys.update : keys.install)}
      </Button>
      {result && (
        <div
          ref={answerBox}
          tabIndex={-1}
          role="status"
          aria-label={t(keys.installed)}
          className="flex items-start gap-2 rounded-md border border-emerald-300/60 bg-emerald-50 p-3 text-emerald-950 dark:border-emerald-400/20 dark:bg-emerald-950/40 dark:text-emerald-100"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">{t(keys.installed)}</p>
            {result.files.length > 0 && (
              <details className="text-xs">
                <FoldSummary>
                  {t('skills.installedFiles')} <TitleCount>{result.files.length}</TitleCount>
                </FoldSummary>
                <ul
                  className="mt-1.5 space-y-0.5 font-mono [overflow-wrap:anywhere]"
                  aria-label={t('skills.installedFiles')}
                >
                  {result.files.map((f) => (
                    <li key={f.path}>
                      <WholePath path={f.path} />{' '}
                      <span className="opacity-80">· {t(`skills.action.${f.action}`)}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        </div>
      )}
      {failure && (
        <div
          ref={answerBox}
          tabIndex={-1}
          role="alert"
          aria-label={t(keys.failedAria)}
          className="flex items-start gap-2 rounded-md border border-rose-300/60 bg-rose-50 p-3 text-rose-950 dark:border-rose-400/20 dark:bg-rose-950/40 dark:text-rose-100"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-sm font-medium">{t(keys.failed, { status: failure.status })}</p>
            <p className="text-xs [overflow-wrap:anywhere]">{failure.message}</p>
            <p className="text-xs">{t('skills.failedHint')}</p>
            <Button variant="outline" size="sm" disabled={install.isPending} onClick={press}>
              <RefreshCw data-icon="inline-start" className={install.isPending ? 'animate-spin' : ''} />{' '}
              {t('loading.retry')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

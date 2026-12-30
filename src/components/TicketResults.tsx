import { useQueries } from '@tanstack/react-query'
import { AppWindow, GitPullRequest } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { openPreview } from '#/components/PreviewWindow'
import { previewCheck, type TicketRunsShown } from '#/components/RunsCard'
import { Tip } from '#/components/ui/tooltip'
import type { TicketFull, TicketGit } from '#/lib/api'
import { previewBrowserUrl, previewTab } from '#/lib/previewWindow'

const LINK =
  'inline-flex items-center gap-1 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * What the ticket's work has to show, on the line under its title: its pull requests, and the previews that
 * run now. The cards that hold them come after the ticket's fields, and on a phone after the whole feed.
 */
export function TicketResults({ t, git, runs }: { t: TicketFull; git?: TicketGit; runs: TicketRunsShown }) {
  const { t: tr } = useTranslation()
  const checks = useQueries({ queries: runs.links.map(previewCheck) })
  const repos = git?.repos ?? []
  const prs = repos.length > 1 ? repos.flatMap((r) => r.pr ?? []) : t.pr ? [t.pr] : []
  const previews = [
    ...(runs.data?.repos ?? [])
      .flatMap((r) => r.runs)
      .flatMap((r) =>
        r.type === 'preview' && r.state?.status === 'running'
          ? [{ workspaceId: r.state.workspaceId, runId: r.id, label: r.name, run: r.state }]
          : [],
      ),
    // The links agents set, once the board has seen them answer.
    ...runs.links
      .filter((_, i) => checks[i]?.data?.running)
      .map((w) => ({
        workspaceId: w.id,
        runId: null,
        label: runs.links.length > 1 ? w.name : tr('runsSettings.typePreview'),
        run: { url: w.previewUrl, proxyUrl: null, remoteUrl: null },
      })),
  ]
  return (
    <>
      {prs.map(
        (pr) =>
          pr.url && (
            <Tip key={pr.url} content={tr('overview.openOnGithub')}>
              <a href={pr.url} target="_blank" rel="noreferrer" className={LINK}>
                <GitPullRequest className="size-3.5 text-muted-foreground" />
                {tr('reviewResult.pr', { number: pr.number })}
              </a>
            </Tip>
          ),
      )}
      {previews.map((p) => {
        const tab = previewTab({ ...p, ticketId: t.id, title: t.title })
        const browser = previewBrowserUrl(p.run)
        const face = (
          <>
            <AppWindow className="size-3.5 text-muted-foreground" />
            <span className="max-w-40 truncate">{p.label}</span>
          </>
        )
        const key = `${p.workspaceId}:${p.runId}`
        if (tab)
          return (
            <Tip key={key} content={tr('runsCard.openTip')}>
              <button type="button" className={LINK} onClick={() => openPreview(tab)}>
                {face}
              </button>
            </Tip>
          )
        return (
          browser && (
            <a key={key} href={browser} target="_blank" rel="noreferrer" className={LINK}>
              {face}
            </a>
          )
        )
      })}
    </>
  )
}

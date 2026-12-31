import { Link } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import {
  FolderGit2,
  FolderX,
  GitBranch,
  GitPullRequestClosed,
  Layers,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CutPath } from '#/components/PathText'
import { RowProjectName } from '#/components/Scope'
import { TitleTip } from '#/components/TitleTip'
import { TitleCount } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Card, CardAction, CardContent, CardHeader } from '#/components/ui/card'
import { Tip } from '#/components/ui/tooltip'
import type { CleanupReport } from '#/lib/api'
import { type GithubRow, goesOnGithub, type KeptRow, type PendingRow, type Why } from '#/lib/cleanupCards'
import { shortSha } from '#/lib/format'

/** The rows of the Cleanup page's cards, and of its dialog: what of a ticket goes, or stays and why. */

type Leftover = CleanupReport['tickets'][number]
type Branch = Leftover['branches'][number]
type Tree = Branch['worktrees'][number]

/** What a row needs of the page around it. */
export interface RowView {
  /** The name of the stage a ticket was closed in when it is not a Done one, '' otherwise. */
  closedAs: (t: Leftover) => string
  /** The project's name when several are picked. */
  nameOf: (projectId: number) => string | undefined
  /** GitHub, or origin where the remote is somewhere else. */
  hostOf: (b: Branch) => string
}

export const whyText = (w: Why, tr: TFunction) => tr(`cleanup.why.${w.key}`, w.with ?? {})

/** How many rows a card draws at first, and adds at a time. */
const PAGE = 50

/** One card: its name with what it holds behind the i, what acts on all of it, and its rows. */
export function CleanupCard<T>({
  heading,
  about,
  action,
  items,
  children,
}: {
  heading: string
  about: string
  action?: ReactNode
  items: T[]
  children: (item: T) => ReactNode
}) {
  const { t: tr } = useTranslation()
  const [shown, setShown] = useState(PAGE)
  return (
    <section aria-label={heading}>
      <Card size="sm">
        <CardHeader>
          <TitleTip heading={heading} count={items.length} about={about} className="text-sm font-medium" />
          {action && <CardAction>{action}</CardAction>}
        </CardHeader>
        <CardContent>
          <ul className="divide-y">{items.slice(0, shown).map(children)}</ul>
          {items.length > shown && (
            <Button variant="ghost" size="sm" className="mt-2" onClick={() => setShown(shown + PAGE)}>
              {tr('workTimeline.card.showMore')} <TitleCount>{items.length - shown}</TitleCount>
            </Button>
          )}
        </CardContent>
      </Card>
    </section>
  )
}

/** A row: what it is of, what is in it, and its one control at the end. */
export function Row({
  ticket,
  projectId,
  view,
  before,
  action,
  children,
  ...data
}: {
  ticket: Leftover | null
  projectId: number
  view: RowView
  before?: ReactNode
  action?: ReactNode
  children: ReactNode
  'data-row'?: string
}) {
  const stage = ticket && view.closedAs(ticket)
  return (
    <li className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0" {...data}>
      {before}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          {ticket && <TicketLink ticket={ticket} />}
          {stage && <span className="text-xs text-muted-foreground">{stage}</span>}
          <RowProjectName name={view.nameOf(projectId)} />
        </div>
        {children}
      </div>
      {action}
    </li>
  )
}

const TicketLink = ({ ticket: t }: { ticket: Leftover }) => (
  <Link
    to="/projects/$id/features/$ticketId"
    params={{ id: String(t.projectId), ticketId: String(t.id) }}
    className="flex max-w-full min-w-0 items-center gap-1 text-sm font-medium hover:underline"
  >
    {t.parentId && <Layers aria-hidden className="size-3 shrink-0 text-muted-foreground" />}
    <span className="min-w-0 truncate">
      <span className="text-muted-foreground">#{t.id}</span> {t.title}
    </span>
  </Link>
)

const PARTS = 'flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground'

/** A branch by its name, its commits in the tooltip; its repo when that is not the ticket's first. */
function BranchPart({
  ticket,
  branch: b,
  host,
  here,
}: {
  ticket: Leftover
  branch: Branch
  host: string
  /** Whether what is on this machine goes: its copy on GitHub is then said beside it. */
  here: boolean
}) {
  const { t: tr } = useTranslation()
  const there = goesOnGithub(b)
  const at = [
    b.local && tr('cleanup.at.here', { sha: shortSha(b.local) }),
    b.remote && tr('cleanup.at.there', { host, sha: shortSha(b.remote) }),
  ]
  return (
    <>
      <span className="inline-flex max-w-full min-w-0 items-center gap-1">
        <GitBranch aria-hidden className="size-3 shrink-0" />
        <Tip content={at.filter(Boolean).join('\n') || b.name}>
          <span className="min-w-0 truncate font-mono text-foreground">{b.name}</span>
        </Tip>
        {b.repo && b.repo.id !== ticket.repo?.id && <span className="shrink-0">{b.repo.name}</span>}
        {here && there && <span className="shrink-0">+ {host}</span>}
      </span>
      {there &&
        b.openPrs.map((pr) => (
          <span key={pr.number} className="inline-flex items-center gap-1">
            <GitPullRequestClosed aria-hidden className="size-3 shrink-0" />
            {tr('cleanup.closesPr', { number: pr.number })}
          </span>
        ))}
    </>
  )
}

function TreePart({ tree: w }: { tree: Tree }) {
  const { t: tr } = useTranslation()
  const stops = [
    ...w.previews.map((p) => ({ key: `run-${p.workspaceId}`, text: tr('cleanup.stopsPreview') })),
    ...w.linkedPreviews.map((l) => ({
      key: `link-${l.workspaceId}`,
      text: tr('cleanup.stopsServer', { port: l.port }),
    })),
  ]
  return (
    <>
      <Tip content={w.path}>
        <div className="flex max-w-full min-w-0 items-center gap-1 font-mono sm:max-w-80">
          <FolderGit2 aria-hidden className="size-3 shrink-0" />
          <CutPath path={w.path} />
        </div>
      </Tip>
      {stops.map((s) => (
        <span key={s.key} className="text-amber-700 dark:text-amber-400">
          {s.text}
        </span>
      ))}
    </>
  )
}

const Warn = ({ children, about }: { children: ReactNode; about?: string }) => {
  const line = (
    <span className="inline-flex max-w-full items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
      <TriangleAlert aria-hidden className="size-3 shrink-0" />
      <span className="min-w-0">{children}</span>
    </span>
  )
  return about ? <Tip content={about}>{line}</Tip> : line
}

function Unmerged({ branches }: { branches: Branch[] }) {
  const { t: tr } = useTranslation()
  const lost = branches.flatMap((b) => (b.unmerged ? [b.unmerged.commits] : []))
  const count = lost.reduce<number | null>((n, c) => (n === null || c === null ? null : n + c), 0)
  return (
    <Warn>
      {count === null ? tr('cleanup.warn.unmerged') : tr('cleanup.warn.unmergedCommits', { count })}
    </Warn>
  )
}

/** All a ticket's Delete takes, each thing once, and what to look at first. */
export function PendingParts({ row, view }: { row: PendingRow; view: RowView }) {
  const { t: tr } = useTranslation()
  const { ticket, branches, worktrees, entries, warnings } = row
  const dirty = worktrees.flatMap((w) => (w.changes ? [w.changes] : []))
  const files = dirty.flatMap((c) => c.files)
  const count = dirty.reduce((n, c) => n + c.count, 0)
  return (
    <>
      <div className={PARTS}>
        {branches.map((b) => (
          <BranchPart
            key={`${b.repo?.path}:${b.name}`}
            ticket={ticket}
            branch={b}
            host={view.hostOf(b)}
            here
          />
        ))}
        {worktrees.map((w) => (
          <TreePart key={w.path} tree={w} />
        ))}
        {entries.length > 0 && (
          <Tip content={entries.map((e) => e.name).join('\n')}>
            <span className="inline-flex items-center gap-1">
              <FolderX aria-hidden className="size-3 shrink-0" />
              {tr('cleanup.entries', { count: entries.length })}
            </span>
          </Tip>
        )}
      </div>
      {warnings.length > 0 && (
        <div className={PARTS}>
          {warnings.includes('unmerged') && <Unmerged branches={branches} />}
          {warnings.includes('uncommitted') && (
            <Warn about={[...files, ...(count > files.length ? ['…'] : [])].join('\n')}>
              {tr('cleanup.warn.uncommitted', { count })}
            </Warn>
          )}
        </div>
      )}
    </>
  )
}

export function GithubParts({ row, view }: { row: GithubRow; view: RowView }) {
  const { ticket, branch, warnings } = row
  return (
    <div className={PARTS}>
      <BranchPart ticket={ticket} branch={branch} host={view.hostOf(branch)} here={false} />
      {warnings.length > 0 && <Unmerged branches={[branch]} />}
    </div>
  )
}

/** What stays, and why. */
export function KeptParts({ row, view }: { row: KeptRow; view: RowView }) {
  const { t: tr } = useTranslation()
  const branch = row.ticket?.branches.find((b) => b.name === row.name && b.remoteStays)
  const Icon = row.kind === 'worktree' ? FolderGit2 : row.kind === 'workspace' ? FolderX : GitBranch
  return (
    <div className={PARTS}>
      <Tip content={row.path || row.name}>
        <span className="inline-flex max-w-full min-w-0 items-center gap-1 font-mono text-foreground sm:max-w-80">
          <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          <CutPath path={row.name} />
        </span>
      </Tip>
      {row.repo && <span>{row.repo}</span>}
      {row.kind === 'github' && branch && <span>{view.hostOf(branch)}</span>}
      <span className="min-w-0 break-words">{whyText(row.why, tr)}</span>
    </div>
  )
}

/** Why a delete stopped, and the button that goes on from there. */
export function RetryButton({ pending, onClick }: { pending: boolean; onClick: () => void }) {
  const { t: tr } = useTranslation()
  return (
    <Tip content={tr('loading.retry')}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 max-sm:size-11"
        aria-label={tr('loading.retry')}
        disabled={pending}
        onClick={onClick}
      >
        <RefreshCw />
      </Button>
    </Tip>
  )
}

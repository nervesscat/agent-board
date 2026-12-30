import type { DeleteItem, DeleteResult } from '#/server/cleanupActions'
import type { CleanupReport, LeftoverBranch, LeftoverTicket, LeftoverWorktree } from '#/server/cleanup'
import type en from '#/i18n/locales/en.json'

/**
 * What the Cleanup page may delete by the ticket's stage alone, sorted into its three cards: what goes
 * from this machine (`pendingRow`), what is only on GitHub (`githubRows`), and what stays, with why
 * (`keptRows`). The server decides what a delete takes with the same functions, on a report read just
 * before it acts, so the page never offers what the server means to keep.
 */

/** Why something stays or did not go: a text under `cleanup.why`, and what it names. */
export type WhyKey = keyof (typeof en)['cleanup']['why']
export interface Why {
  key: WhyKey
  with?: Record<string, string | number>
}
export const why = (key: WhyKey, named?: Why['with']): Why => (named ? { key, with: named } : { key })

/** What a row warns about: it goes only once the human ticked it. */
export type Warning = 'unmerged' | 'uncommitted'

/** What a ticket's Delete takes from this machine, with the GitHub copy of each branch that has one. */
export interface PendingRow {
  ticket: LeftoverTicket
  branches: LeftoverBranch[]
  worktrees: LeftoverWorktree[]
  /** Workspaces still registered at a folder that is gone. */
  entries: LeftoverTicket['entries']
  warnings: Warning[]
}
export interface GithubRow {
  ticket: LeftoverTicket
  branch: LeftoverBranch
  warnings: Warning[]
}
export interface KeptRow {
  id: string
  /** Null for a worktree no ticket names. */
  ticket: LeftoverTicket | null
  projectId: number
  kind: 'branch' | 'github' | 'worktree' | 'workspace'
  name: string
  /** Where a workspace's folder is: its name alone does not say. */
  path?: string
  repo: string | null
  why: Why
}

/** Whether a branch is on this machine: itself, or a worktree of it that goes with it. */
const isHere = (b: LeftoverBranch) => !!b.local || b.worktrees.some((w) => !w.main && !w.stays)
/** Whether work of it may have been forgotten: never merged, and not given up by every ticket it is of. */
const mayBeForgotten = (ticket: LeftoverTicket, b: LeftoverBranch) =>
  !!b.unmerged && (!ticket.cancelled || b.alsoDone)
/** Whether its copy on GitHub goes with it. */
export const goesOnGithub = (b: LeftoverBranch) => !!b.remote && !b.stays && !b.remoteStays

/** Each worktree of the ticket once: under the branch it is on, when it is listed under several. */
function treesOf(ticket: LeftoverTicket) {
  const trees = new Map<string, { tree: LeftoverWorktree; branch: LeftoverBranch }>()
  for (const branch of ticket.branches)
    for (const tree of branch.worktrees) {
      if (tree.main) continue
      if (!trees.has(tree.path) || tree.branch === branch.name) trees.set(tree.path, { tree, branch })
    }
  return [...trees.values()]
}

/** What the ticket's Delete takes; null when nothing of it is on this machine that may go. */
export function pendingRow(ticket: LeftoverTicket): PendingRow | null {
  const trees = treesOf(ticket).filter(({ tree, branch }) => !tree.stays && !branch.stays)
  const worktrees = trees.map((t) => t.tree)
  const branches = ticket.branches.filter((b) => !b.stays && (!!b.local || trees.some((t) => t.branch === b)))
  const entries = ticket.entries.filter((e) => !e.stays)
  if (!branches.length && !entries.length) return null
  const warnings: Warning[] = []
  if (branches.some((b) => mayBeForgotten(ticket, b))) warnings.push('unmerged')
  if (worktrees.some((w) => w.changes)) warnings.push('uncommitted')
  return { ticket, branches, worktrees, entries, warnings }
}

/** The ticket's branches that are on GitHub alone, and may go there. */
export const githubRows = (ticket: LeftoverTicket): GithubRow[] =>
  ticket.branches
    .filter((b) => goesOnGithub(b) && !isHere(b))
    .map((branch) => ({
      ticket,
      branch,
      warnings: mayBeForgotten(ticket, branch) ? (['unmerged'] as const).slice() : [],
    }))

/** What of the ticket stays, each thing once, with why. */
export function keptRows(ticket: LeftoverTicket): KeptRow[] {
  const row = (kind: KeptRow['kind'], name: string, repo: LeftoverBranch['repo'], because: Why): KeptRow => ({
    id: `${kind}:${ticket.id}:${repo?.path ?? ''}:${name}`,
    ticket,
    projectId: ticket.projectId,
    kind,
    name,
    repo: repo && repo.id !== ticket.repo?.id ? repo.name : null,
    why: because,
  })
  return [
    ...ticket.branches.flatMap((b) =>
      b.stays
        ? [row('branch', b.name, b.repo, b.stays)]
        : b.remote && b.remoteStays
          ? [row('github', b.name, b.repo, b.remoteStays)]
          : [],
    ),
    // One on a branch that stays is said by the branch.
    ...treesOf(ticket).flatMap(({ tree, branch }) =>
      tree.stays && !branch.stays ? [row('worktree', tree.path, branch.repo, tree.stays)] : [],
    ),
    ...ticket.entries.flatMap((e) =>
      e.stays ? [{ ...row('workspace', e.name, null, e.stays), id: `workspace:${e.id}`, path: e.path }] : [],
    ),
  ]
}

export interface Cards {
  pending: PendingRow[]
  github: GithubRow[]
  kept: KeptRow[]
}

export function cardsOf(report: Pick<CleanupReport, 'tickets' | 'untracked'>): Cards {
  return {
    pending: report.tickets.map(pendingRow).filter((r) => r !== null),
    github: report.tickets.flatMap(githubRows),
    kept: [
      ...report.tickets.flatMap(keptRows),
      ...report.untracked.map((w) => ({
        id: `untracked:${w.projectId}:${w.path}`,
        ticket: null,
        projectId: w.projectId,
        kind: 'worktree' as const,
        name: w.path,
        repo: w.repo,
        why: why('untracked'),
      })),
    ],
  }
}

/** Its open PRs, each by its repo too: two repos number theirs alike. */
const prsOf = (b: LeftoverBranch) => b.openPrs.map((pr) => ({ repoId: b.repo!.id, number: pr.number }))

/** The request for a row of the first card: all the human was shown, so that nothing else goes. */
export function ticketItem(row: PendingRow): DeleteItem {
  return {
    ticketId: row.ticket.id,
    branch: row.branches[0]?.name ?? '',
    kind: 'ticket',
    sha: null,
    seen: {
      branches: row.branches.map((b) => ({
        repoId: b.repo!.id,
        path: b.repo!.path,
        name: b.name,
        local: b.local,
        remote: goesOnGithub(b) ? b.remote : null,
      })),
      worktrees: row.worktrees.map((w) => ({ path: w.path, head: w.head, changes: w.changes?.key ?? null })),
      entries: row.entries.map((e) => e.id),
      prs: row.branches.filter(goesOnGithub).flatMap(prsOf),
    },
    accept: row.warnings,
  }
}

/** The request for a row of the second card. */
export function githubItem(row: GithubRow): DeleteItem {
  const { branch: b } = row
  return {
    ticketId: row.ticket.id,
    branch: b.name,
    kind: 'github',
    sha: b.remote,
    repoId: b.repo!.id,
    seen: { branches: [], worktrees: [], entries: [], prs: prsOf(b) },
    accept: row.warnings,
  }
}

/** Which row an item or its result is of: a ticket's in the first card, a branch's in the second. */
export const itemKey = (item: Pick<DeleteItem, 'ticketId' | 'kind' | 'branch' | 'repoId'>) =>
  item.kind === 'ticket' ? `ticket:${item.ticketId}` : `github:${item.ticketId}:${item.repoId}:${item.branch}`

/**
 * Whether `next` asks for nothing `before` did not: no other commit, folder, change, PR or warning. A retry
 * of what is left then needs no second question.
 */
export function asksNoMore(before: DeleteItem | DeleteResult, next: DeleteItem): boolean {
  const was = before.seen
  const now = next.seen
  if (!was || !now || (next.sha && next.sha !== before.sha)) return false
  return (
    (next.accept ?? []).every((w) => before.accept?.includes(w)) &&
    now.branches.every((b) =>
      was.branches.some(
        (o) =>
          o.path === b.path &&
          o.name === b.name &&
          (!b.local || b.local === o.local) &&
          (!b.remote || b.remote === o.remote),
      ),
    ) &&
    now.worktrees.every((w) =>
      was.worktrees.some((o) => o.path === w.path && o.head === w.head && o.changes === w.changes),
    ) &&
    now.entries.every((e) => was.entries.includes(e)) &&
    now.prs.every((n) => was.prs.some((o) => o.repoId === n.repoId && o.number === n.number))
  )
}

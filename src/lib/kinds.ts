/**
 * What a project is for. Every project lists one or more kinds. Software is the kind a project has
 * always had: repositories, branches, PRs, CI, previews and review rounds over a diff. The other
 * kinds keep their work out of git, so the git side is hidden for a project none of whose kinds is
 * software, and the rest of the board (tickets, stages, agents, the gallery) works as before.
 */
export const KINDS = [
  'software',
  'music',
  'art',
  'writing',
  'video',
  'research',
  'lawyer',
  'accountant',
  'cybersecurity',
  'life',
] as const

export type Kind = (typeof KINDS)[number]

export const KIND_LABELS: Record<Kind, string> = {
  software: 'Software',
  music: 'Music',
  art: 'Art',
  writing: 'Writing',
  video: 'Video',
  research: 'Research',
  lawyer: 'Lawyer',
  accountant: 'Accountant',
  cybersecurity: 'Cybersecurity',
  life: 'Life',
}

/** Every project starts as software: that is what all existing projects are. */
export const DEFAULT_KINDS: readonly Kind[] = ['software']

/**
 * The menu pages that only make sense with git (PRs, previews, cleanup of branches and worktrees, repositories).
 * Hidden for a project with no software kind. The Workflow page is every kind's: each kind has its own steps.
 */
export const GIT_SIDE_PAGES = ['nav.prs', 'nav.previews', 'nav.cleanup', 'nav.repositories'] as const

/**
 * The menu pages that only make sense without git: the plain folders a project with no software kind
 * keeps its work in. Hidden for a project with a software kind, which keeps its repositories instead.
 */
export const FOLDER_SIDE_PAGES = ['nav.folders'] as const

/**
 * The top-level phases a ticket of a project with no software kind starts with: the work, then its
 * summary. The git phases (Pushed, PR, CI, Preview, Merged) are facts the board reads from git, so a
 * project without git has none of them.
 */
export const NON_SOFTWARE_PHASES: readonly string[] = ['Implementation', 'Summary']

export function isKind(value: unknown): value is Kind {
  return typeof value === 'string' && (KINDS as readonly string[]).includes(value)
}

/** The kinds a project lists, in the order KINDS gives them, each once. Null when none is valid. */
export function cleanKinds(kinds: readonly string[]): Kind[] | null {
  const valid = KINDS.filter((k) => kinds.includes(k))
  return valid.length > 0 ? valid : null
}

/**
 * The principal kind a project's defaults follow: the one it names when that is one of its kinds, else the first
 * of its kinds in KINDS order (so a principal that was removed from the kinds gives way to the first one left).
 */
export function principalOf(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): Kind {
  const list = cleanKinds(kinds ?? DEFAULT_KINDS) ?? [...DEFAULT_KINDS]
  return isKind(principal) && list.includes(principal) ? principal : list[0]!
}

/** The secondary kinds of a project: its kinds minus the principal, each once, in KINDS order. */
export function secondaryKinds(
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): Kind[] {
  const lead = principalOf(kinds, principal)
  return (cleanKinds(kinds ?? DEFAULT_KINDS) ?? []).filter((k) => k !== lead)
}

/** Whether the project's git side shows: any of its kinds is software. */
export function hasGitSide(kinds: readonly string[] | null | undefined): boolean {
  return (kinds ?? DEFAULT_KINDS).includes('software')
}

/**
 * The default phases a project's kinds imply, or null for the built-in list. A project with software
 * among its kinds keeps the built-in list; one with only other kinds gets the non-software preset.
 */
export function presetPhases(kinds: readonly string[] | null | undefined): string[] | null {
  return hasGitSide(kinds) ? null : [...NON_SOFTWARE_PHASES]
}

/**
 * Keeps the menu pages a project shows: its git-side pages only when it has a software kind, and its
 * folders page only when it has none.
 */
export function visibleNavPages<T extends string>(
  pages: readonly T[],
  kinds: readonly string[] | null | undefined,
): T[] {
  const hidden = new Set<string>(hasGitSide(kinds) ? FOLDER_SIDE_PAGES : GIT_SIDE_PAGES)
  return pages.filter((page) => !hidden.has(page))
}

/** The sections of a ticket's page that only a project with software has: what is run, and the branch. */
const GIT_SIDE_SECTIONS: readonly string[] = ['ticket.runs', 'ticket.branch', 'ticket.workspaces']

/** Whether a project of these kinds has this part of a page or of the menu at all, whatever its layout shows. */
export const kindHas = (part: string, kinds: readonly string[] | null | undefined): boolean =>
  GIT_SIDE_SECTIONS.includes(part) ? hasGitSide(kinds) : visibleNavPages([part], kinds).length > 0

/**
 * The kinds after a click on one of them: added in KINDS order, or removed. The last one can go too: who picks another
 * kind may take the first one off before. A project needs one, so the form that asks does not send none.
 */
export function toggleKind(kinds: readonly Kind[], kind: Kind): Kind[] {
  if (kinds.includes(kind)) return kinds.filter((k) => k !== kind)
  return KINDS.filter((k) => k === kind || kinds.includes(k))
}

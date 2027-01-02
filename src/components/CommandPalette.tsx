'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import {
  Archive,
  CornerDownLeft,
  LayoutGrid,
  Loader2,
  Plug,
  Search,
  Settings,
  Settings2,
  Ticket,
  X,
  Zap,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { NewTicket } from '#/components/NewTicket'
import { RowProjectName } from '#/components/Scope'
import { Button } from '#/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '#/components/ui/dialog'
import { DelayedLoading } from '#/components/Loading'
import { LAYOUT_ICONS } from '#/components/layoutIcons'
import { Input } from '#/components/ui/input'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { type Me, errorMessage, get, post, type Project, type RunOutcome, type TicketRow } from '#/lib/api'
import {
  type PaletteGroup,
  type PaletteItem,
  type PaletteKind,
  groupItems,
  rankItems,
  shownSubtitle,
} from '#/lib/commandPalette'
import { shared } from '#/i18n'
import { LANGUAGE_NAME, type Language } from '#/i18n/languages'
import { composing } from '#/lib/composing'
import { copyText } from '#/lib/copyText'
import { hasGitSide, type Kind, KINDS } from '#/lib/kinds'
import { boardLabel } from '#/lib/kindWords'
import { defaultLayout } from '#/lib/layout'
import { inDesktopApp, onMac } from '#/lib/machine'
import { ALL_PROJECTS, textOfChoice, useProjectChoice, useProjects } from '#/lib/project'
import { onlyProject, parseScope } from '#/lib/scope'
import { type ScopeView, useScopeView } from '#/lib/scopeView'
import { projectTabSearch, validateSettingsSearch } from '#/lib/settingsTabs'
import { stageBadge, stageOf } from '#/lib/stages'
import { keepSearchRows, ticketsQuery } from '#/lib/tickets'
import { NEW_START } from '#/lib/trail'
import { cn } from '#/lib/utils'

/** Where a remembered palette pick is kept, and how many are kept. */
const RECENTS_KEY = 'command-palette.recents'
const RECENTS_MAX = 6

type Icon = typeof Ticket

/** An item as the palette holds it: what it is, and how to run it. `Icon`: a page's own, as the menu draws it. */
type Entry = PaletteItem & { run: () => void; Icon?: Icon }

/** A group as drawn: the kinds of a search, plus the Recent one an empty box shows. */
type Group = { kind: PaletteKind | 'recent'; label: string; items: Entry[] }

const KIND_ICON: Record<PaletteKind, Icon> = {
  ticket: Ticket,
  page: LayoutGrid,
  setting: Settings2,
  action: Zap,
}

const PROJECT_PATHS = {
  overview: '/projects/$id',
  board: '/projects/$id/features',
  roadmap: '/projects/$id/roadmap',
  prs: '/projects/$id/prs',
  previews: '/projects/$id/previews',
  gallery: '/projects/$id/gallery',
  team: '/projects/$id/agents',
  workflow: '/projects/$id/workflow',
  daily: '/projects/$id/daily',
  cleanup: '/projects/$id/cleanup',
  repositories: '/projects/$id/repositories',
  folders: '/projects/$id/folders',
  instructions: '/projects/$id/instructions',
} as const

type ProjectPath = (typeof PROJECT_PATHS)[keyof typeof PROJECT_PATHS]

/**
 * The texts of the pages and settings are `palette.page.<text>` and `palette.setting.<text>`: a title, a
 * subtitle and the words the item is found by (English ones too, whatever the language).
 */
type PageText =
  | 'overview'
  | 'board'
  | 'roadmap'
  | 'prs'
  | 'previews'
  | 'gallery'
  | 'team'
  | 'workflow'
  | 'daily'
  | 'cleanup'
  | 'repositories'
  | 'folders'
  | 'instructions'
  | 'home'
  | 'dailyGlobal'
  | 'connect'
  | 'settingsGlobal'
type SettingText =
  | 'theme'
  | 'defaultAgent'
  | 'previewsLimit'
  | 'updates'
  | 'agentRoles'
  | 'tailnet'
  | 'reports'
  | 'devices'
  | 'instructions'
  | 'instructionsHistory'
  | 'defaultPhases'
  | 'tagSuggestions'
  | 'stalledTickets'
  | 'notifications'
  | 'stages'
  | 'runs'
  | 'layout'
  | 'agentTokens'
  | 'skills'

/** The words an item is found by, from the comma-separated text. */
const words = (text: string) => text.split(',').map((word) => word.trim())

/** What only a project with code has (its `git` side), and what only one without has (its `folders`). */
type Side = 'git' | 'folders'

const PROJECT_PAGES: { key: string; to: ProjectPath; id: PageText; Icon: Icon; side?: Side }[] = [
  {
    key: 'overview',
    to: PROJECT_PATHS.overview,
    id: 'overview',
    Icon: LAYOUT_ICONS['nav.overview'],
  },
  {
    key: 'board',
    to: PROJECT_PATHS.board,
    id: 'board',
    Icon: LAYOUT_ICONS['nav.features'],
  },
  {
    key: 'roadmap',
    to: PROJECT_PATHS.roadmap,
    id: 'roadmap',
    Icon: LAYOUT_ICONS['nav.roadmap'],
  },
  {
    key: 'prs',
    to: PROJECT_PATHS.prs,
    id: 'prs',
    Icon: LAYOUT_ICONS['nav.prs'],
    side: 'git',
  },
  {
    key: 'previews',
    to: PROJECT_PATHS.previews,
    id: 'previews',
    Icon: LAYOUT_ICONS['nav.previews'],
    side: 'git',
  },
  {
    key: 'gallery',
    to: PROJECT_PATHS.gallery,
    id: 'gallery',
    Icon: LAYOUT_ICONS['nav.gallery'],
  },
  {
    key: 'team',
    to: PROJECT_PATHS.team,
    id: 'team',
    Icon: LAYOUT_ICONS['nav.agents'],
  },
  {
    key: 'workflow',
    to: PROJECT_PATHS.workflow,
    id: 'workflow',
    Icon: LAYOUT_ICONS['nav.workflow'],
  },
  {
    key: 'daily',
    to: PROJECT_PATHS.daily,
    id: 'daily',
    Icon: LAYOUT_ICONS['nav.daily'],
  },
  {
    key: 'cleanup',
    to: PROJECT_PATHS.cleanup,
    id: 'cleanup',
    Icon: LAYOUT_ICONS['nav.cleanup'],
    side: 'git',
  },
  {
    key: 'repositories',
    to: PROJECT_PATHS.repositories,
    id: 'repositories',
    Icon: LAYOUT_ICONS['nav.repositories'],
    side: 'git',
  },
  {
    key: 'folders',
    to: PROJECT_PATHS.folders,
    id: 'folders',
    Icon: LAYOUT_ICONS['nav.folders'],
    side: 'folders',
  },
  {
    key: 'instructions',
    to: PROJECT_PATHS.instructions,
    id: 'instructions',
    Icon: LAYOUT_ICONS['nav.instructions'],
  },
]

const GLOBAL_PAGES: {
  key: string
  to: '/' | '/daily' | '/agents' | '/settings'
  id: PageText
  Icon: Icon
}[] = [
  {
    key: 'home',
    to: '/',
    id: 'home',
    Icon: LayoutGrid,
  },
  {
    key: 'daily-global',
    to: '/daily',
    id: 'dailyGlobal',
    Icon: LAYOUT_ICONS['nav.daily'],
  },
  {
    key: 'connect',
    to: '/agents',
    id: 'connect',
    Icon: Plug,
  },
  {
    key: 'settings-global',
    to: '/settings',
    id: 'settingsGlobal',
    Icon: Settings,
  },
]

type SectionText = { title: string; subtitle: string; keywords: string[] }

type Section = {
  key: string
  /** Its words, in `palette.setting`; or, where the section's own say it as shortly, those (`text`). */
  id?: SettingText
  text?: (t: TFunction) => SectionText
  hash: string
  /** The page the section lives on; the settings page unless the section moved elsewhere. */
  path?: ProjectPath
  /** Only the human sees it: an agent's pages leave it out too. */
  humanOnly?: boolean
  /** The page draws it only while sign-in is on (a board with sign-in off has no passkeys). */
  signInOnly?: boolean
  /** The page draws it only in a project of this side. */
  side?: Side
}

const sectionText = (section: Section, t: TFunction): SectionText =>
  section.text?.(t) ?? {
    title: t(`palette.setting.${section.id!}.title`),
    subtitle: t(`palette.setting.${section.id!}.subtitle`),
    keywords: words(t(`palette.setting.${section.id!}.keywords`)),
  }

const BOARD_SETTINGS: Section[] = [
  {
    key: 'theme',
    id: 'theme',
    hash: 'theme',
  },
  {
    key: 'look',
    text: (t) => ({
      title: t('settings.board.look.title'),
      subtitle: t('settings.board.look.colour'),
      keywords: words(t('palette.setting.theme.keywords')),
    }),
    hash: 'look',
  },
  {
    key: 'language',
    // Found by the name of each language in that language too: the reader may not read the one shown.
    text: (t) => ({
      title: t('settings.board.language.title'),
      subtitle: LANGUAGE_NAME[shared.language as Language] ?? '',
      keywords: Object.values(LANGUAGE_NAME),
    }),
    hash: 'language',
  },
  {
    key: 'default-agent',
    id: 'defaultAgent',
    hash: 'default-agent',
  },
  {
    key: 'previews-limit',
    id: 'previewsLimit',
    hash: 'previews',
  },
  {
    key: 'updates',
    id: 'updates',
    hash: 'updates',
    humanOnly: true,
  },
  {
    key: 'agent-roles',
    id: 'agentRoles',
    hash: 'agent-roles',
    humanOnly: true,
  },
  {
    key: 'tailnet',
    id: 'tailnet',
    hash: 'tailnet',
    humanOnly: true,
  },
  {
    key: 'reports',
    id: 'reports',
    hash: 'reports',
    humanOnly: true,
  },
  {
    key: 'devices',
    id: 'devices',
    hash: 'devices',
    humanOnly: true,
    signInOnly: true,
  },
]

const PROJECT_SETTINGS: Section[] = [
  {
    key: 'instructions',
    id: 'instructions',
    hash: 'instructions',
    path: PROJECT_PATHS.instructions,
  },
  {
    key: 'instructions-history',
    id: 'instructionsHistory',
    hash: 'instructions-history',
    path: PROJECT_PATHS.instructions,
  },
  {
    key: 'kinds',
    text: (t) => ({
      title: t('kinds.legend'),
      subtitle: KINDS.map((k) => t(`kinds.label.${k}`)).join(', '),
      keywords: ['kinds'],
    }),
    hash: 'kinds',
  },
  {
    key: 'default-phases',
    id: 'defaultPhases',
    hash: 'default-phases',
  },
  {
    key: 'tag-suggestions',
    id: 'tagSuggestions',
    hash: 'tag-suggestions',
  },
  {
    key: 'stalled-tickets',
    id: 'stalledTickets',
    hash: 'stalled-tickets',
  },
  {
    key: 'waiting-too-long',
    text: (t) => ({
      title: t('projectSettings.waitingLong.title'),
      subtitle: t('projectSettings.waitingLong.label'),
      keywords: [],
    }),
    hash: 'waiting-too-long',
  },
  {
    key: 'notifications',
    id: 'notifications',
    hash: 'notifications',
  },
  {
    key: 'stages',
    id: 'stages',
    hash: 'stages',
  },
  {
    key: 'runs',
    id: 'runs',
    hash: 'runs',
    side: 'git',
  },
  {
    key: 'resume',
    text: (t) => ({ title: t('resumeSettings.title'), subtitle: t('resumeSettings.command'), keywords: [] }),
    hash: 'resume',
  },
  {
    key: 'layout',
    id: 'layout',
    hash: 'layout',
  },
]

const CONNECT_SECTIONS: Section[] = [
  {
    key: 'agent-tokens',
    id: 'agentTokens',
    hash: 'agent-tokens',
    humanOnly: true,
  },
  {
    key: 'skills',
    id: 'skills',
    hash: 'review-skills',
  },
]

/**
 * The project and ticket the URL is on, for the pages and actions the palette offers there: a project's
 * pages, and the Settings page on its project tab.
 */
function where(pathname: string, search: Record<string, unknown>) {
  const project = /^\/projects\/([^/]+)(?:\/(.*))?$/.exec(pathname)
  const ticket = project ? /^features\/(\d+)/.exec(project[2] ?? '') : null
  const own = onlyProject(parseScope(project?.[1])) ?? null
  const settings = pathname === '/settings' ? validateSettingsSearch(search) : {}
  return {
    projectId: project ? own : settings.tab === 'project' ? (settings.project ?? null) : null,
    ticketId: ticket ? Number(ticket[1]) : null,
  }
}

/** Ctrl+F (⌘F), and Ctrl+K (⌘K on macOS alone), the keys many tools search with. */
function opensPalette(event: KeyboardEvent): boolean {
  if (event.altKey || event.shiftKey || event.repeat) return false
  const key = event.key.toLowerCase()
  if (key === 'f') return event.ctrlKey || event.metaKey
  // K stays a rich text editor's own (a link), and Ctrl+K a Mac's (it cuts the rest of a line).
  const editor = event.target instanceof HTMLElement && event.target.isContentEditable
  return key === 'k' && !editor && (onMac() ? event.metaKey : event.ctrlKey)
}

/**
 * The board's command palette: Ctrl+F or Ctrl+K (⌘F, ⌘K on macOS) from any page, or the search button in the top
 * bar on a phone, opens one box over tickets, pages, settings and actions. Arrows move, Enter runs,
 * Escape closes and hands the focus back where it was. An empty box remembers what was picked last.
 */
export function CommandPalette() {
  const { t } = useTranslation()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>
  const { projectId, ticketId } = where(pathname, search)
  // What it searches and whose pages it offers: the project the page is on, or the several picked, on their
  // pages, on Home and on a ticket opened from them. As an address writes them; null for none.
  const choice = useProjectChoice()
  const scopeId =
    choice.kind === 'several' || choice.kind === 'all'
      ? textOfChoice(choice)!
      : projectId !== null
        ? String(projectId)
        : null
  const view = useScopeView(scopeId ?? '')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [active, setActive] = useState(0)
  const [recentKeys, setRecentKeys] = useState<string[]>([])
  const [newTicketOpen, setNewTicketOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const openRef = useRef(false)
  const restoreFocus = useRef<HTMLElement | null>(null)
  openRef.current = open

  // The project's stages and layout, for the ticket badges and the pages it has.
  const projectQuery = useQuery({
    queryKey: ['project', String(projectId)],
    queryFn: () => get<Project>(`/api/projects/${projectId}`),
    enabled: projectId !== null,
  })
  const project = projectQuery.data
  const { data: projects } = useProjects()
  const { data: me } = useQuery({
    queryKey: ['me'],
    queryFn: () => get<Me>('/api/me'),
    staleTime: Infinity,
  })

  // Every ticket not archived, lanes included, for the recents an empty box shows: a lane opened here is
  // remembered, so it has to resolve from the same list the search reads.
  const allTickets = useQuery({
    ...ticketsQuery(scopeId ?? 0, 'all'),
    enabled: open && scopeId !== null,
  })
  // `#12` searches the board for 12 (the server finds a ticket by its number); the rest of a query
  // such as `#12 deploy` is kept for the ranking, which then needs the title to match it too.
  // The search covers every ticket not archived, lanes included, as the Recent list does.
  const number = /^#?(\d+)(?:\s+(.+))?$/.exec(debounced)
  const ticketSearch = number ? number[1]! : debounced
  const found = useQuery({
    ...ticketsQuery(scopeId ?? 0, 'all', ticketSearch),
    enabled: open && scopeId !== null && ticketSearch !== '',
    placeholderData: keepSearchRows(scopeId ?? 0, 'all'),
  })
  // With no search (the box is empty, or the debounce has not passed yet) `found` is the unsearched list,
  // which shares its cache key with the Recent list: its rows are no search results, so they are not ranked.
  const ticketItems = (ticketSearch === '' ? [] : (found.data ?? [])).map((row) =>
    ticketEntry(row, view, navigate, t),
  )
  const allTicketItems = (allTickets.data ?? []).map((row) => ticketEntry(row, view, navigate, t))

  const startStop = useMutation({
    mutationFn: (what: 'start' | 'stop') =>
      post<{ results: RunOutcome[] }>(`/api/tickets/${ticketId}/runs/${what}`),
    onSuccess: ({ results }, what) => {
      const refused = results.filter((r) => !r.ok)
      if (refused.length)
        toast.warning(
          t(what === 'start' ? 'palette.notStarted' : 'palette.notStopped', {
            count: refused.length,
            details: refused.map((r) => `${r.name} (${r.reason})`).join('; '),
          }),
        )
      else if (what === 'stop' && !results.length) toast.info(t('palette.nothingRunning'))
      qc.invalidateQueries({ queryKey: ['ticket-runs'] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })

  // Opened by the browser's own key for finding a word: whoever meant that one is told how to get it.
  const [byFind, setByFind] = useState(false)
  const openPalette = useCallback((find = false) => {
    restoreFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setQuery('')
    setDebounced('')
    setActive(0)
    setByFind(find)
    setOpen(true)
  }, [])

  const close = useCallback(() => {
    setOpen(false)
    // Base UI's dialog hands the focus back too; this makes sure it happens once the popup is gone.
    const back = restoreFocus.current
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        // An action that opened another dialog (New ticket) keeps the focus itself.
        if (back?.isConnected && !document.querySelector('[data-slot="dialog-content"][data-open]'))
          back.focus()
      }),
    )
  }, [])

  // Esc closes; the dialog's own close is the same path.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || composing(event)) return
      event.preventDefault()
      close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  // Its keys open it from anywhere, before the browser's own search. F pressed again is the browser's: it finds a word
  // on the page, which this search does not. The desktop app has no such bar.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!opensPalette(event)) return
      event.stopPropagation()
      const find = event.key.toLowerCase() === 'f' && !inDesktopApp()
      if (openRef.current && find) return close()
      event.preventDefault()
      if (openRef.current) {
        input.current?.focus()
        input.current?.select()
      } else openPalette(find)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [openPalette, close])

  // The search waits a beat: typing a title does not send a request per key.
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 180)
    return () => clearTimeout(timer)
  }, [query])

  useEffect(() => {
    setActive(0)
  }, [query])

  // Recents are this browser's, read after mount so the served page and the first client render agree.
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]')
      if (Array.isArray(saved))
        setRecentKeys(saved.filter((k): k is string => typeof k === 'string').slice(0, RECENTS_MAX))
    } catch {}
  }, [])

  const rememberKey = (key: string) => {
    const next = [key, ...recentKeys.filter((k) => k !== key)].slice(0, RECENTS_MAX)
    setRecentKeys(next)
    try {
      localStorage.setItem(RECENTS_KEY, JSON.stringify(next))
    } catch {}
  }

  const select = (entry: Entry) => {
    rememberKey(entry.key)
    setOpen(false)
    // Let the palette go and the focus settle before an action opens another dialog.
    window.setTimeout(() => entry.run(), 0)
  }

  // The pages, settings and actions of where the box was opened.
  const staticItems: Entry[] = []
  const sideOf = (kinds: readonly Kind[] | undefined): Side => (hasGitSide(kinds) ? 'git' : 'folders')
  const side = sideOf(project?.kinds)
  if (scopeId !== null) {
    // Of several projects, the pages any of them has.
    const sides = new Set(view.projects.length ? view.projects.map((p) => sideOf(p.kinds)) : [side])
    // As the menu has them: the project's own order, or the default one for several.
    const menu: string[] = (project?.layout ?? defaultLayout()).map((it) => it.id)
    const place = (page: (typeof PROJECT_PAGES)[number]) =>
      menu.indexOf(
        page.id === 'board' ? 'nav.features' : page.id === 'team' ? 'nav.agents' : `nav.${page.id}`,
      )
    for (const page of [...PROJECT_PAGES].sort((a, b) => place(a) - place(b))) {
      if (page.side && !sides.has(page.side)) continue
      // The board has the name the menu gives it, for the project's lead kind; "Board" finds it too.
      const board = page.id === 'board'
      staticItems.push({
        key: `page:${scopeId}:${page.key}`,
        kind: 'page',
        title: board ? boardLabel(view.lead, t) : t(`palette.page.${page.id}.title`),
        subtitle: t(board ? 'palette.page.board.title' : `palette.page.${page.id}.subtitle`),
        keywords: words(t(`palette.page.${page.id}.keywords`)),
        Icon: page.Icon,
        run: () => navigate({ to: page.to, params: { id: scopeId }, state: NEW_START }),
      })
    }
    // A view of the board's page with no page of its own, which nothing else says is there.
    staticItems.push({
      key: `page:${scopeId}:archived`,
      kind: 'page',
      title: t('ticketList.archived'),
      Icon: Archive,
      subtitle: boardLabel(view.lead, t),
      run: () =>
        navigate({
          to: '/projects/$id/features',
          params: { id: scopeId },
          search: { view: 'archived' },
          state: NEW_START,
        }),
    })
    staticItems.push({
      key: `action:new-ticket:${scopeId}`,
      kind: 'action',
      title: t('newTicket.newTicket'),
      subtitle: view.combined
        ? undefined
        : project
          ? t('palette.createIn', { name: project.name })
          : t('palette.createInThis'),
      keywords: words(t('palette.keywords.newTicket')),
      run: () => setNewTicketOpen(true),
    })
  }
  if (projectId !== null) {
    // A project's settings are one project's: of the several picked, only a ticket's page names one.
    for (const section of PROJECT_SETTINGS) {
      if (section.side && section.side !== side) continue
      staticItems.push({
        key: `setting:${projectId}:${section.key}`,
        kind: 'setting',
        ...sectionText(section, t),
        run: () =>
          section.path
            ? navigate({ to: section.path, params: { id: String(projectId) }, hash: section.hash })
            : navigate({ to: '/settings', search: projectTabSearch(projectId), hash: section.hash }),
      })
    }
    if (ticketId !== null) {
      staticItems.push({
        key: `action:copy-ticket-link:${projectId}:${ticketId}`,
        kind: 'action',
        title: t('palette.copyLink'),
        subtitle: t('palette.copyLinkText'),
        keywords: words(t('palette.keywords.copyLink')),
        run: () => {
          void copyText(
            `${window.location.origin}/projects/${projectId}/features/${ticketId}`,
            t('palette.linkCopied'),
          )
        },
      })
      if (side === 'git')
        staticItems.push(
          {
            key: `action:start-preview:${projectId}:${ticketId}`,
            kind: 'action',
            title: t('palette.startPreview'),
            subtitle: t('palette.startPreviewText'),
            keywords: words(t('palette.keywords.startPreview')),
            run: () => startStop.mutate('start'),
          },
          {
            key: `action:stop-preview:${projectId}:${ticketId}`,
            kind: 'action',
            title: t('palette.stopPreview'),
            subtitle: t('palette.stopPreviewText'),
            keywords: words(t('palette.keywords.stopPreview')),
            run: () => startStop.mutate('stop'),
          },
        )
    }
  }
  for (const page of GLOBAL_PAGES) {
    staticItems.push({
      key: `page:global:${page.key}`,
      kind: 'page',
      title: t(`palette.page.${page.id}.title`),
      subtitle: t(`palette.page.${page.id}.subtitle`),
      keywords: words(t(`palette.page.${page.id}.keywords`)),
      Icon: page.Icon,
      run: () => navigate({ to: page.to, state: NEW_START }),
    })
  }
  for (const section of BOARD_SETTINGS) {
    if (section.humanOnly && me?.agent) continue
    // The section is only on the page while sign-in is on; until that is known, leave it out.
    if (section.signInOnly && me?.authOff !== false) continue
    staticItems.push({
      key: `setting:global:${section.key}`,
      kind: 'setting',
      ...sectionText(section, t),
      run: () => navigate({ to: '/settings', hash: section.hash }),
    })
  }
  for (const section of CONNECT_SECTIONS) {
    if (section.humanOnly && me?.agent) continue
    staticItems.push({
      key: `setting:global:connect-${section.key}`,
      kind: 'setting',
      ...sectionText(section, t),
      run: () => navigate({ to: '/agents', hash: section.hash }),
    })
  }
  if (projects && projects.length > 1) {
    const name = t('projectSwitcher.all')
    staticItems.push({
      key: 'action:switch-project:all',
      kind: 'action',
      title: t('palette.switchTo', { name }),
      subtitle: choice.kind === 'all' ? t('palette.currentProject') : undefined,
      keywords: [...words(t('palette.keywords.switchProject')), name],
      run: () => navigate({ to: '/projects/$id', params: { id: ALL_PROJECTS }, state: NEW_START }),
    })
  }
  for (const p of projects ?? []) {
    staticItems.push({
      key: `action:switch-project:${p.id}`,
      kind: 'action',
      title: t('palette.switchTo', { name: p.name }),
      subtitle: String(p.id) === scopeId ? t('palette.currentProject') : t('palette.openOverview'),
      keywords: [...words(t('palette.keywords.switchProject')), p.name],
      run: () => navigate({ to: '/projects/$id', params: { id: String(p.id) }, state: NEW_START }),
    })
  }

  const q = query.trim()
  const searching = q !== '' && (q !== debounced || found.isFetching)
  let groups: Group[]
  if (q === '') {
    const byKey = new Map([...staticItems, ...allTicketItems].map((item) => [item.key, item]))
    const recent = recentKeys.map((key) => byKey.get(key)).filter((item): item is Entry => item !== undefined)
    groups = recent.length
      ? [{ kind: 'recent', label: t('palette.recent'), items: recent }]
      : groupItems(staticItems).map((group) => asGroup(group, t))
  } else {
    groups = groupItems(rankItems([...ticketItems, ...staticItems], q)).map((group) => asGroup(group, t))
  }
  const flat = groups.flatMap((group) => group.items)

  useEffect(() => {
    setActive((at) => (flat.length === 0 ? 0 : Math.min(at, flat.length - 1)))
  }, [flat.length])

  useEffect(() => {
    if (!open || !flat.length) return
    document.getElementById(`command-palette-option-${active}`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open, flat.length])

  const move = (by: number) => {
    if (!flat.length) return
    setActive((at) => (at + by + flat.length) % flat.length)
  }

  return (
    <>
      <Tip content={t('palette.searchTip', { keys: onMac() ? '⌘F' : `${t('palette.ctrl')}+F` })}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('palette.search')}
          onClick={() => (open ? input.current?.focus() : openPalette())}
        >
          <Search />
        </Button>
      </Tip>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true)
          else close()
        }}
      >
        <DialogContent
          showCloseButton={false}
          initialFocus={input}
          className="top-[10vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        >
          <DialogTitle className="sr-only">{t('palette.search')}</DialogTitle>
          <DialogDescription className="sr-only">{t('palette.description')}</DialogDescription>
          <div className="flex items-center gap-2 border-b px-3 focus-within:border-ring">
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <Input
              ref={input}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // The keys of an IME composition are the input method's: its Enter confirms a word, it does not open a result.
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  move(1)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  move(-1)
                } else if (e.key === 'Enter') {
                  const entry = flat[active]
                  if (entry) {
                    e.preventDefault()
                    select(entry)
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  close()
                }
              }}
              role="combobox"
              aria-label={t('palette.search')}
              aria-controls="command-palette-list"
              aria-expanded={open}
              aria-autocomplete="list"
              aria-activedescendant={flat.length ? `command-palette-option-${active}` : undefined}
              placeholder={t('palette.placeholder')}
              className="h-11 rounded-none border-0 bg-transparent px-0 focus-visible:ring-0 dark:bg-transparent"
            />
            {searching && (
              <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
            )}
            <Tip content={t('palette.close')} hoverOnly>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('palette.close')}
                onClick={close}
                className="shrink-0"
              >
                <X />
              </Button>
            </Tip>
          </div>
          <div
            id="command-palette-list"
            role="listbox"
            aria-label={t('palette.results')}
            className="max-h-[min(60vh,26rem)] overflow-x-hidden overflow-y-auto overscroll-contain p-1"
          >
            {q === '' && allTickets.isLoading && recentKeys.some((k) => k.startsWith('ticket:')) && (
              <DelayedLoading label={t('loading.recentTickets')} className="space-y-2 px-2 py-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-4 w-1/2" />
              </DelayedLoading>
            )}
            {flat.map((entry, index) => {
              const Icon = entry.Icon ?? KIND_ICON[entry.kind]
              const group = groupOf(groups, entry)
              const newGroup = index === 0 || groupOf(groups, flat[index - 1]!) !== group
              const about = shownSubtitle(entry, q, flat)
              return (
                <div key={entry.key}>
                  {newGroup && (
                    <div className="flex items-center gap-2 px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                      {group.label}
                    </div>
                  )}
                  <div
                    id={`command-palette-option-${index}`}
                    role="option"
                    aria-selected={index === active}
                    data-active={index === active || undefined}
                    className={cn(
                      'flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm',
                      index === active ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/60',
                    )}
                    onMouseMove={() => {
                      if (index !== active) setActive(index)
                    }}
                    onClick={() => select(entry)}
                  >
                    <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        {entry.kind === 'ticket' && (
                          <span className="text-muted-foreground">#{entry.ticketId} </span>
                        )}
                        {entry.title}
                      </div>
                      {entry.parent && (
                        <div data-testid="palette-parent" className="truncate text-xs text-muted-foreground">
                          {entry.parent}
                        </div>
                      )}
                      <RowProjectName name={entry.project} />
                      {about && (
                        <div
                          data-testid="palette-meta"
                          className="min-w-0 text-xs break-words text-muted-foreground"
                        >
                          {about}
                        </div>
                      )}
                    </div>
                    {entry.stage && (
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium',
                          stageBadge(entry.stage),
                        )}
                      >
                        {entry.stage.name}
                      </span>
                    )}
                    {index === active && (
                      <CornerDownLeft className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                  </div>
                </div>
              )
            })}
            {!flat.length && (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground" role="status">
                {searching
                  ? t('palette.searching')
                  : q
                    ? t('palette.noMatches', { query: q })
                    : t('palette.type')}
              </p>
            )}
          </div>
          {byFind && (
            <p className="border-t px-3 py-2 text-right text-[11px] text-muted-foreground pointer-coarse:hidden">
              {/* i18n-ignore: key names */}
              <kbd className="rounded border bg-muted px-1">{onMac() ? '⌘' : t('palette.ctrl')}</kbd>{' '}
              <kbd className="rounded border bg-muted px-1">F</kbd> {t('palette.findHere')}
            </p>
          )}
        </DialogContent>
      </Dialog>
      {scopeId !== null && (
        <NewTicket projectId={scopeId} open={newTicketOpen} onOpenChange={setNewTicketOpen} trigger={false} />
      )}
    </>
  )
}

/** A ticket as the palette draws and runs it. */
function ticketEntry(
  ticket: TicketRow,
  view: ScopeView,
  navigate: ReturnType<typeof useNavigate>,
  t: TFunction,
): Entry {
  const { projectId } = ticket
  const stage = stageOf(view.stagesOf(projectId), ticket.status)
  // A lane names its parent on a line of its own, so a row found under its parent's name reads as that
  // lane; the assignee and the tags stay on the line below, which wraps rather than being cut off.
  return {
    key: `ticket:${projectId}:${ticket.id}`,
    kind: 'ticket',
    title: ticket.title,
    parent: ticket.parent
      ? `${t('overview.laneOf', { id: ticket.parent.id })} ${ticket.parent.title}`
      : undefined,
    project: view.nameOf(projectId),
    subtitle: [ticket.assignee, ...(ticket.tags ?? [])].filter(Boolean).join(' · ') || undefined,
    ticketId: ticket.id,
    keywords: [
      String(ticket.id),
      `#${ticket.id}`,
      view.nameOf(projectId) ?? '',
      ticket.assignee ?? '',
      ...(ticket.tags ?? []),
    ],
    stage: { name: stage.name, color: stage.color, kind: stage.kind },
    run: () =>
      navigate({
        to: '/projects/$id/features/$ticketId',
        params: { id: String(projectId), ticketId: String(ticket.id) },
      }),
  }
}

const asGroup = (group: PaletteGroup<Entry>, t: TFunction): Group => ({
  kind: group.kind,
  label: t(`palette.kinds.${group.kind}`),
  items: group.items,
})

/** The group an item is in (the one whose list holds it), for the header drawn above it. */
const groupOf = (groups: Group[], item: Entry) =>
  groups.find((group) => group.items.includes(item)) ?? groups[0]!

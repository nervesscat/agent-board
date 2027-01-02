import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  FileText,
  GitPullRequest,
  Hand,
  Hourglass,
  Inbox,
  MessageSquare,
  Play,
  Scale,
  Unplug,
  Workflow,
} from 'lucide-react'
import { createContext, useContext, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { Actor, ClaimedActor } from '#/components/Actor'
import { AgentsAtWork } from '#/components/AgentsAtWork'
import { CardHeading } from '#/components/CardHeading'
import { AgentAvatar } from '#/components/AgentAvatar'
import { Empty } from '#/components/Empty'
import { GettingStarted } from '#/components/GettingStarted'
import { useSettleInstructions } from '#/components/InstructionsHistory'
import { Leftovers } from '#/components/Leftovers'
import { LoadFailed } from '#/components/LoadProblem'
import { Markdown } from '#/components/Markdown'
import { Notes } from '#/components/Notes'
import { ScopeErrors } from '#/components/Scope'
import { BlockedTasksBadge, DecisionBadge, Progress } from '#/components/TicketBoard'
import { Badge, TitleCount } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { cn } from 'cn'
import { SkeletonCard } from '#/components/Loading'
import { Tip } from '#/components/ui/tooltip'
import { stallFor } from '#/components/StallLine'
import { CHART_HASH } from '#/lib/decisionChart'
import { WorkLine, WorkMark } from '#/components/WorkStatus'
import { timelineFromActivity, stallStage } from '#/lib/activityTimeline'
import { threadAnchor } from '#/lib/anchors'
import { defaultLayout, type AreaId } from '#/lib/layout'
import { errorMessage, post, type ProjectSummary, type SummaryPayload as Payload } from '#/lib/api'
import { heardAgo } from '#/lib/agentsAtWork'
import { ago, clock, sinceClock, stamp } from '#/lib/format'
import { named } from '#/lib/named'
import { carriedPosts, needKeys, undismissed, useDismissedNeeds } from '#/lib/needsYou'
import { readThrough } from '#/lib/kept'
import { ALL_PROJECTS, BlocksOf, RowProject } from '#/lib/project'
import { useEntryFlag } from '#/lib/remembered'
import { projectTabSearch } from '#/lib/settingsTabs'
import { carryingOverStages, stageBadge, stageOf } from '#/lib/stages'
import { useServerOffset } from '#/lib/useNow'
import { onServerClock, workDuration, workStateName } from '#/lib/workStatus'
import type { Stalled } from '#/lib/workTimeline'

/**
 * Home with every project: a card stands only where it has something in it, and is as tall as that takes. A project's own
 * Overview keeps every card, in its place.
 */
const EveryProject = createContext(false)

/**
 * Where things stand, for one project (its Overview) or every project (Home, one block each): what
 * waits on the human, what is in progress, what got done today, what is next, and what carries over
 * from before today. Refreshed every 30 seconds while the page is visible.
 */
export function Summary({
  projectId,
  scope,
}: {
  projectId?: number
  /** Several projects, as a request writes them; every project without it. */
  scope?: string
}) {
  const { t: tr } = useTranslation()
  const picked = projectId ?? scope
  const { data, isLoading, error } = useQuery({
    queryKey: ['summary', picked ?? 'all'],
    queryFn: readThrough<Payload>(`/api/summary${picked ? `?projectId=${picked}` : ''}`),
    refetchInterval: 30_000,
  })
  // What this browser remembers of Needs you as opened, for the actor who asked (this browser's alone).
  const [dismissed, dismiss] = useDismissedNeeds(data?.actor)
  // The stall minutes are counted on the server's clock, from the moment this summary was taken, so a
  // browser whose clock is off shows the same minutes as the ticket page. 0 before the summary arrives.
  const now = onServerClock(Date.now(), useServerOffset(data?.generatedAt))
  if (isLoading) return <SummarySkeleton />
  // A refetch that fails keeps the summary it had: the error is a line above it, and the open notes stay.
  if (!data)
    return <LoadFailed error={error} text={tr('overview.loadError', { error: errorMessage(error) })} />
  const refreshError = error ? (
    <p role="alert" className="text-sm break-words text-destructive">
      {tr('overview.loadError', { error: errorMessage(error) })}
    </p>
  ) : null
  if (!data.projects.length && !data.errors?.length)
    return (
      <>
        {refreshError}
        <GettingStarted />
      </>
    )
  // Only the entries the human has not opened yet, and counts to match.
  const projects = data.projects.map((p) => undismissed(p, dismissed))
  if (projectId)
    return (
      <>
        {refreshError}
        <ProjectBlock p={projects[0]!} now={now} dismiss={dismiss} />
        <Leftovers projectId={projectId} />
      </>
    )
  return (
    <EveryProject value={true}>
      <div className="space-y-10">
        {refreshError}
        {data.errors && <ScopeErrors head={{ errors: data.errors }} />}
        <PhoneGettingStarted />
        {projects.map((p) => (
          <section key={p.project.id} className="space-y-3">
            <h2 className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere">
              <Tip content={tr('overview.projectOverview', { name: p.project.name })}>
                <Link to="/projects/$id" params={{ id: String(p.project.id) }} className="hover:underline">
                  {p.project.name}
                </Link>
              </Tip>
            </h2>
            <BlocksOf value={scope ?? ALL_PROJECTS}>
              <ProjectBlock p={p} now={now} dismiss={dismiss} />
            </BlocksOf>
          </section>
        ))}
        <Leftovers />
      </div>
    </EveryProject>
  )
}

/**
 * The top bar's Getting started entry folds into the Pages menu on a phone, which leads to Home's card: Home
 * shows it there, with every project or with one chosen.
 */
export function PhoneGettingStarted() {
  return (
    <div className="empty:hidden md:hidden">
      <GettingStarted dismissable />
    </div>
  )
}

/** The placeholder of a summary while it loads: the shape of its cards, in place of their content. */
export function SummarySkeleton() {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <SkeletonCard lines={6} className="lg:col-span-full lg:h-[28rem]" />
      <SkeletonCard lines={2} className="lg:col-span-full" />
      {[0, 1, 2].map((i) => (
        <SkeletonCard key={i} lines={4} />
      ))}
    </div>
  )
}

/** What every Overview card is given: the project, the clock, and how to remember an opened entry. */
type CardProps = { p: ProjectSummary; now: number; dismiss: (key: string) => void }

/** Each card of the block; which show and in what order is the project's layout. */
const CARDS: Record<AreaId<'overview'>, (props: CardProps) => ReactNode> = {
  'overview.needsYou': NeedsYou,
  'overview.agents': Agents,
  'overview.inProgress': InProgress,
  'overview.doneToday': DoneToday,
  'overview.lostContact': LostContact,
  'overview.carryingOver': CarryingOver,
  'overview.notes': ProjectNotes,
}

/** Whether a card has nothing to say of a project. The agents' and the notes' read their own, and answer it themselves. */
const NOTHING_IN: Partial<Record<AreaId<'overview'>, (p: ProjectSummary) => boolean>> = {
  'overview.needsYou': (p) => !p.needsYou.total,
  'overview.inProgress': (p) => !p.inProgress.length,
  'overview.doneToday': (p) => !p.doneToday.tickets.length && !p.doneToday.prs.length,
  'overview.lostContact': (p) => !p.lostContact.length,
  'overview.carryingOver': (p) => !carriedOver(p).length,
}

/** The cards that stand side by side on a desktop, and the columns there are for as many of them. */
const BESIDE: readonly AreaId<'overview'>[] = [
  'overview.lostContact',
  'overview.inProgress',
  'overview.doneToday',
]
const COLUMNS = ['', '', 'lg:grid-cols-2', 'lg:grid-cols-3']

const CARD_ORDER = defaultLayout().map((it) => it.id as string)
/** Whether the project put its cards in an order of its own (Settings, Layout); hiding some keeps the usual one. */
const reordered = (cards: readonly AreaId<'overview'>[]) =>
  cards.some((card, i) => i > 0 && CARD_ORDER.indexOf(card) < CARD_ORDER.indexOf(cards[i - 1]!))

/** The cards as rows of a desktop: those that stand side by side share one while they follow each other. */
function rowsOf(cards: readonly AreaId<'overview'>[]) {
  const rows: AreaId<'overview'>[][] = []
  for (const card of cards) {
    const last = rows.at(-1)
    if (last && BESIDE.includes(card) && BESIDE.includes(last[0]!)) last.push(card)
    else rows.push([card])
  }
  return rows
}

/** The project's cards. A name in them is one of its own agents, on Home too, whose address is no project's. */
function ProjectBlock(props: CardProps) {
  return (
    <RowProject value={props.p.project.id}>
      <ProjectCards {...props} />
    </RowProject>
  )
}

function ProjectCards({ p, now, dismiss }: CardProps) {
  const { t: tr } = useTranslation()
  const every = useContext(EveryProject)
  if (!p.project.overview.length)
    return (
      <Empty>
        <Trans
          i18nKey="overview.allHidden"
          components={{
            goto: (
              <Link
                to="/settings"
                search={projectTabSearch(p.project.id)}
                hash="layout"
                className="underline"
              />
            ),
          }}
        />
      </Empty>
    )
  const cards = every ? p.project.overview.filter((card) => !NOTHING_IN[card]?.(p)) : p.project.overview
  const draw = (card: AreaId<'overview'>) => {
    const Shown = CARDS[card]
    return <Shown key={card} p={p} now={now} dismiss={dismiss} />
  }
  return (
    <>
      {every && !p.needsYou.total && !cards.some((card) => NOTHING_IN[card]) && (
        <Quiet>{tr('overview.needsYou.empty')}</Quiet>
      )}
      {reordered(cards) ? (
        // An order of its own is followed on every screen.
        <div className="space-y-4 empty:hidden">
          {rowsOf(cards).map((row) => (
            <div
              key={row[0]}
              className={cn('grid gap-4 empty:hidden lg:[&>*]:order-none!', COLUMNS[row.length])}
            >
              {row.map(draw)}
            </div>
          ))}
        </div>
      ) : (
        // On a desktop the first row is Needs you alone, the second Lost contact, In progress and Done today
        // in that order, and Carrying over closes the block full width. A phone keeps the layout's order,
        // stacked, so the order classes start at `lg`. With every project the second row is shared by the ones it has.
        <div
          className={cn(
            // Tab and a screen reader go through the cards as they are seen (in a browser that knows reading-flow).
            'grid gap-4 empty:hidden lg:[reading-flow:grid-order]',
            every ? COLUMNS[cards.filter((card) => BESIDE.includes(card)).length] : 'lg:grid-cols-3',
          )}
        >
          {cards.map(draw)}
        </div>
      )}
    </>
  )
}

// --- building blocks ---

/**
 * Reviewed and Revert, the human's two answers to an orchestrator's change of a workflow (workflowHistory.ts):
 * either one refreshes Needs you, the project and its summary.
 */
function useSettleWorkflow(projectId: string) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, action }: { id: number; action: 'review' | 'revert' }) =>
      post(`/api/workflow/changes/${id}/${action}`),
    onSuccess: (_, { action }) => {
      toast.success(
        action === 'review'
          ? t('overview.needsYou.workflowReviewed')
          : t('overview.needsYou.workflowReverted'),
      )
      void qc.invalidateQueries({ queryKey: ['project', projectId] })
      void qc.invalidateQueries({ queryKey: ['projects'] })
      void qc.invalidateQueries({ queryKey: ['summary'] })
      void qc.invalidateQueries({ queryKey: ['workflow', projectId] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
}

function Section({
  id,
  icon: Icon,
  title,
  count,
  rows,
  extra,
  className = '',
  scroll = false,
  children,
}: {
  /** The project and the card: what its unfolded list is remembered under. */
  id: string
  icon: typeof Inbox
  title: string
  count?: number
  /** How many entries it renders, when the server sends fewer than `count`: what View all reveals. */
  rows?: number
  /** After the count: what among them needs attention. */
  extra?: ReactNode
  className?: string
  /** A fixed height (a cap on a phone, and with every project) with the content scrolling under the header. */
  scroll?: boolean
  children: ReactNode
}) {
  // On a phone the scroll cards show their first three entries and a way to see the rest.
  const { t: tr } = useTranslation()
  const [expanded, setExpanded] = useEntryFlag(`overview.all.${id}`)
  const shown = Math.min(count ?? 0, rows ?? count ?? 0)
  const more = scroll && shown > 3
  const every = useContext(EveryProject)
  return (
    <Card size="sm" className={cn(scroll && ['lg:max-h-[28rem]', !every && 'lg:h-[28rem]'], className)}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Icon className="size-4 text-muted-foreground" /> <CardHeading>{title}</CardHeading>
          {count !== undefined && count > 0 && <TitleCount>{count}</TitleCount>}
          {extra}
        </CardTitle>
      </CardHeader>
      <CardContent
        data-scroll={scroll ? '' : undefined}
        className={cn(
          'space-y-3',
          scroll && 'min-h-0 flex-1 overflow-x-hidden overflow-y-auto pr-2',
          more && !expanded && 'max-md:[&>ul>*:nth-child(n+4)]:hidden',
        )}
      >
        {children}
      </CardContent>
      {more && (
        <div className="px-(--card-spacing) md:hidden">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? tr('overview.showFewer') : tr('overview.viewAll', { count: shown })}
          </Button>
        </div>
      )}
    </Card>
  )
}

/** How long ago, short; the moment, and who when the row does not name them, in its tooltip. */
function When({ at, by = '' }: { at: string; by?: string }) {
  const { t: tr } = useTranslation()
  return (
    <Tip content={by ? tr('ticketPage.summaryBy', { name: by, when: stamp(at) }) : stamp(at)}>
      <span className="shrink-0">{ago(at)}</span>
    </Tip>
  )
}

const Quiet = ({ children }: { children: ReactNode }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
)

/** One line of a section: an icon, what it is (usually a link), and the details under it. */
/** A row's link, over the whole of it: a tap beside the words opens it too. */
const WHOLE_ROW = 'after:absolute after:inset-0'
/** What else a row holds that is pressed, or has a tooltip, stands above that link. */
const OVER_ROW = [
  '[&_:is(button,[data-slot=tooltip-trigger])]:relative [&_:is(button,[data-slot=tooltip-trigger])]:z-1',
  '[&_a:not([data-whole-row])]:relative [&_a:not([data-whole-row])]:z-1',
]

/** A row opens where its title leads, wherever it is pressed: a title that is a link is over the whole row. */
function Row({
  icon,
  title,
  meta,
  side,
}: {
  icon?: ReactNode
  title: ReactNode
  meta?: ReactNode
  side?: ReactNode
}) {
  return (
    // What is under the title has the whole width, below the time and the badge beside it too: on a phone those take a
    // third of the row.
    <li
      className={cn(
        'relative grid min-w-0 items-start gap-x-2.5',
        icon ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]',
      )}
    >
      {icon && <span className={cn('mt-0.5 text-muted-foreground [&>svg]:size-4', OVER_ROW)}>{icon}</span>}
      {/* A title may be one long word: an address, a path. */}
      <div
        className={cn(
          'text-sm leading-snug wrap-anywhere',
          '[&>a]:after:absolute [&>a]:after:inset-0',
          !side && 'col-span-2',
          OVER_ROW[0],
        )}
      >
        {title}
      </div>
      {side && <div className={cn('flex items-center gap-1.5', OVER_ROW)}>{side}</div>}
      {meta && (
        <div
          className={cn(
            'col-span-2 mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground',
            icon && 'col-start-2',
            OVER_ROW,
          )}
        >
          {meta}
        </div>
      )}
    </li>
  )
}

const Rows = ({ children }: { children: ReactNode }) => <ul className="space-y-3">{children}</ul>

function TicketLink({
  p,
  id,
  title,
  hash,
  onClick,
  wholeRow = false,
}: {
  p: ProjectSummary
  id: number
  title: string
  hash?: string
  onClick?: () => void
  /** Under the title, yet what its row opens (WHOLE_ROW). */
  wholeRow?: boolean
}) {
  return (
    <Link
      to="/projects/$id/features/$ticketId"
      params={{ id: String(p.project.id), ticketId: String(id) }}
      hash={hash}
      data-whole-row={wholeRow || undefined}
      className={cn('hover:underline', wholeRow && WHOLE_ROW)}
      onClick={onClick}
    >
      <span className="text-muted-foreground">#{id}</span> {title}
    </Link>
  )
}

/** Who holds it: one of the project's agents with its picture, anyone else by their icon; the tooltip says their role. Nobody: nothing. */
function Who({ p, name }: { p: ProjectSummary; name: string }) {
  const { t: tr } = useTranslation()
  if (!name) return null
  const agent = p.agents.find((a) => a.name.toLowerCase() === name.toLowerCase())
  if (!agent) return <Actor name={name} bare />
  return (
    <Tip content={tr('overview.projectAgent', { name: agent.name })}>
      <span className="inline-flex items-center gap-1 font-medium">
        <AgentAvatar agent={agent} />
        {agent.name}
      </span>
    </Tip>
  )
}

function StageBadge({ p, status }: { p: ProjectSummary; status: string }) {
  const stage = stageOf(p.stages, status)
  return (
    <span className={`rounded px-1.5 py-0.5 text-[11px] leading-none font-medium ${stageBadge(stage)}`}>
      {stage.name}
    </span>
  )
}

/** A stalled ticket's details, from the Needs you list that names it: its minutes counted on `now`. */
function stalledOf(p: ProjectSummary, id: number, now: number): Stalled | null {
  const s = p.needsYou.stalled.find((x) => x.ticketId === id)
  return s ? stallFor(s, now) : null
}

// --- the sections ---

/** Right after Needs you: the order class is the same, and cards of one order keep the layout's order. */
function Agents({ p }: CardProps) {
  return <AgentsAtWork p={p} onlyFilled={useContext(EveryProject)} className="lg:order-1 lg:col-span-full" />
}

function ProjectNotes({ p }: CardProps) {
  return <Notes p={p} onlyFilled={useContext(EveryProject)} />
}

/** A day in milliseconds: how a waiting ticket's wait is counted in days. */
const WAITING_DAY_MS = 86_400_000

function NeedsYou({ p, now, dismiss }: CardProps) {
  const { t: tr } = useTranslation()
  const {
    decisions,
    humanWaits,
    prs,
    threads,
    reviews,
    waitingLong,
    blockedTasks,
    instructionChanges,
    workflowChanges,
    stalled,
    charts,
    total,
  } = p.needsYou
  const pid = String(p.project.id)
  // The posts whose ticket has a row of its own here: said in that row, and opened with it.
  const carried = carriedPosts(p.needsYou)
  const ownRow = threads.filter((th) => th.ticketId === null || carried.get(th.ticketId) !== th)
  const openTicket = (ticketId: number, key: string) => {
    dismiss(key)
    const post = carried.get(ticketId)
    if (post) dismiss(needKeys.thread(post))
  }
  const settle = useSettleInstructions(pid)
  const settleWorkflow = useSettleWorkflow(pid)
  return (
    <Section
      id={`${p.project.id}.needsYou`}
      icon={Inbox}
      title={tr('overview.needsYou.title')}
      count={total}
      scroll
      className="lg:order-1 lg:col-span-full"
    >
      {!total ? (
        <Quiet>
          <span data-slot="all-clear">{tr('overview.needsYou.empty')}</span>
        </Quiet>
      ) : (
        <Rows>
          {decisions.map((d) => (
            <Row
              key={`d${d.postId}`}
              icon={<Scale className="text-amber-600 dark:text-amber-400" />}
              title={
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: pid, ticketId: String(d.ticketId) }}
                  hash={`post-${d.postId}`}
                  className="hover:underline"
                  onClick={() => dismiss(needKeys.decision(d))}
                >
                  <Markdown inline links="text">
                    {tr('overview.needsYou.decide', { question: d.question })}
                  </Markdown>
                </Link>
              }
              meta={
                <>
                  <span className="truncate">
                    {d.prTicket ? d.ticketTitle : `#${d.ticketId} ${d.ticketTitle}`}
                  </span>
                  <When at={d.createdAt} by={d.author} />
                </>
              }
            />
          ))}
          {charts.map((c) => (
            <Row
              key={`c${c.ticketId}`}
              icon={<Workflow className="text-amber-600 dark:text-amber-400" />}
              title={
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: pid, ticketId: String(c.ticketId) }}
                  hash={CHART_HASH}
                  className="hover:underline"
                >
                  {tr(
                    !c.ready
                      ? 'overview.needsYou.chartRead'
                      : c.again
                        ? 'overview.needsYou.chartAgain'
                        : 'overview.needsYou.chartApprove',
                  )}
                </Link>
              }
              meta={
                <>
                  <span className="truncate">
                    #{c.ticketId} {c.ticketTitle}
                  </span>
                  <When at={c.at} />
                </>
              }
            />
          ))}
          {humanWaits.map((w) => (
            <Row
              key={`w${w.waitId}`}
              icon={<Hourglass className="text-amber-600 dark:text-amber-400" />}
              title={
                <Link
                  to="/projects/$id/features/$ticketId"
                  params={{ id: pid, ticketId: String(w.ticketId) }}
                  className="hover:underline"
                  onClick={() => dismiss(needKeys.humanWait(w))}
                >
                  <Markdown inline links="text">
                    {w.note || workStateName('waiting', tr)}
                  </Markdown>
                </Link>
              }
              meta={
                <>
                  <span className="truncate">
                    #{w.ticketId} {w.ticketTitle}
                  </span>
                  {w.parent && <span className="truncate">{tr('overview.laneOf', { id: w.parent.id })}</span>}
                  <When at={w.since} by={w.agent} />
                </>
              }
            />
          ))}
          {prs.map((pr) => (
            <Row
              key={`p${pr.id}`}
              icon={<GitPullRequest />}
              title={
                <Link
                  to="/projects/$id/prs"
                  params={{ id: pid }}
                  hash={`pr-${pr.id}`}
                  className="hover:underline"
                  onClick={() => dismiss(needKeys.pr(pr))}
                >
                  {tr('overview.needsYou.reviewPr', { number: pr.number, title: pr.title })}
                </Link>
              }
              meta={
                <>
                  {pr.repo && (
                    <Badge variant="secondary" className="-my-0.5">
                      {pr.repo}
                    </Badge>
                  )}
                  {pr.isDraft && (
                    <Badge variant="outline" className="-my-0.5">
                      {tr('overview.draft')}
                    </Badge>
                  )}
                  <span>{pr.author}</span>
                  <When at={pr.updatedAt} />
                </>
              }
              side={
                <Tip content={tr('overview.openOnGithub')}>
                  <a
                    href={pr.url}
                    target="_blank"
                    rel="noreferrer"
                    // Wide enough to press, with the margin that gives the row its room back.
                    className="-m-1.5 inline-flex size-6.5 items-center justify-center text-muted-foreground hover:text-foreground pointer-coarse:-m-2.5 pointer-coarse:size-8.5"
                    aria-label={named(tr('overview.openOnGithub'), `#${pr.number}`)}
                    onClick={() => dismiss(needKeys.pr(pr))}
                  >
                    <ExternalLink className="size-3.5" />
                  </a>
                </Tip>
              }
            />
          ))}
          {/* Handed over for a look, so right after the PRs: their newest post is in these rows. They open on the
              hand-off, which is the summary; for a family that is only in review by a lane, on its lanes. */}
          {reviews.map((t) => (
            <Row
              key={`r${t.id}`}
              icon={<Eye />}
              title={
                <TicketLink
                  p={p}
                  id={t.id}
                  title={t.title}
                  hash={t.lane ? 'lanes' : 'summary'}
                  onClick={() => openTicket(t.id, needKeys.review(t))}
                />
              }
              {...stageAndWait(
                t.lane && <ItsLane pid={pid} lane={t.lane} />,
                <>
                  {/* The row's own eye is the state's icon: here only how long it waits. */}
                  <WorkLine
                    timeline={{
                      ...timelineFromActivity(null, null),
                      // It waits since it came to this stage, also where the agent's own wait on the person is still open.
                      stage: t.stage,
                    }}
                    now={now}
                    variant="words"
                    told
                    className="text-xs"
                  />
                  <StageBadge p={p} status={t.status} />
                </>,
                <>
                  {t.parent && <span className="truncate">{tr('overview.laneOf', { id: t.parent.id })}</span>}
                  {carried.has(t.id) && <NewestPost th={carried.get(t.id)!} timed={false} />}
                </>,
                !!t.parent || carried.has(t.id),
              )}
            />
          ))}
          {ownRow.map((th) => (
            <Row
              key={`t${th.parentType}${th.parentId}`}
              icon={<MessageSquare />}
              title={
                th.ticketId !== null ? (
                  <Link
                    to="/projects/$id/features/$ticketId"
                    params={{ id: pid, ticketId: String(th.ticketId) }}
                    hash={threadAnchor(th)}
                    className="hover:underline"
                    onClick={() => dismiss(needKeys.thread(th))}
                  >
                    {th.parentType === 'ticket' && !th.prTicket ? (
                      `#${th.ticketId} ${th.title}`
                    ) : th.parentType === 'update' ? (
                      <Markdown inline links="text">
                        {th.title}
                      </Markdown>
                    ) : (
                      th.title
                    )}
                  </Link>
                ) : (
                  <Link
                    to="/projects/$id/prs"
                    params={{ id: pid }}
                    search={th.parentType === 'review' ? { result: th.parentId } : {}}
                    hash={threadAnchor(th)}
                    className="hover:underline"
                    onClick={() => dismiss(needKeys.thread(th))}
                  >
                    {th.title}
                  </Link>
                )
              }
              meta={<NewestPost th={th} />}
            />
          ))}
          {blockedTasks.map((task) => (
            <Row
              key={`b${task.taskId}`}
              icon={<Hand className="text-amber-600 dark:text-amber-400" />}
              title={
                <span>
                  <span className="mr-1.5 rounded bg-amber-500/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    {tr('overview.needsYou.blocked')}
                  </span>
                  {task.parentTask && <span className="text-muted-foreground">{task.parentTask} › </span>}
                  {task.text}
                  {task.reason && (
                    <span className="text-muted-foreground">
                      {': '}
                      <Markdown inline>{task.reason}</Markdown>
                    </span>
                  )}
                </span>
              }
              meta={
                <>
                  <span className="truncate">
                    <TicketLink
                      p={p}
                      id={task.ticketId}
                      title={task.ticketTitle}
                      hash={`task-${task.taskId}`}
                      wholeRow
                      onClick={() => dismiss(needKeys.blockedTask(task))}
                    />
                  </span>
                  {task.parent && (
                    <span className="truncate">{tr('overview.laneOf', { id: task.parent.id })}</span>
                  )}
                </>
              }
            />
          ))}
          {instructionChanges.map((c) => (
            <Row
              key={`i${c.changeId}`}
              icon={<FileText className="text-amber-600 dark:text-amber-400" />}
              title={
                <span>
                  <Link
                    to="/projects/$id/instructions"
                    params={{ id: pid }}
                    hash="instructions-history"
                    className={cn('hover:underline', WHOLE_ROW)}
                    onClick={() => dismiss(needKeys.instructionChange(c))}
                  >
                    {tr('overview.needsYou.instructionsChanged')}
                  </Link>{' '}
                  <Trans
                    i18nKey="overview.needsYou.changedBy"
                    components={{ actor: <Actor name={c.changedBy} /> }}
                  />
                </span>
              }
              meta={
                <>
                  <span className="shrink-0">{ago(c.createdAt)}</span>
                  <span className="flex shrink-0 gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={settle.isPending}
                      onClick={() => settle.mutate({ id: c.changeId, action: 'review' })}
                    >
                      {tr('overview.needsYou.reviewed')}
                    </Button>
                    <Tip
                      content={
                        c.revertable
                          ? tr('overview.needsYou.revertTip')
                          : tr('overview.needsYou.revertBlockedTip')
                      }
                    >
                      <span className="inline-flex">
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={settle.isPending || !c.revertable}
                          onClick={() => settle.mutate({ id: c.changeId, action: 'revert' })}
                        >
                          {tr('overview.needsYou.revert')}
                        </Button>
                      </span>
                    </Tip>
                  </span>
                </>
              }
            />
          ))}
          {workflowChanges.map((c) => (
            <Row
              key={`w${c.changeId}`}
              icon={<Workflow className="text-amber-600 dark:text-amber-400" />}
              title={
                <span>
                  <Link
                    to="/projects/$id/workflow"
                    params={{ id: pid }}
                    className={cn('hover:underline', WHOLE_ROW)}
                    onClick={() => dismiss(needKeys.workflowChange(c))}
                  >
                    {tr(
                      c.reviewed ? 'overview.needsYou.workflowReviewed' : 'overview.needsYou.workflowChanged',
                    )}
                  </Link>{' '}
                  <Trans
                    i18nKey="overview.needsYou.changedBy"
                    components={{ actor: <Actor name={c.changedBy} /> }}
                  />
                </span>
              }
              meta={
                <>
                  <span className="shrink-0">{ago(c.createdAt)}</span>
                  <span className="flex shrink-0 gap-1.5">
                    {!c.reviewed && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={settleWorkflow.isPending}
                        onClick={() => settleWorkflow.mutate({ id: c.changeId, action: 'review' })}
                      >
                        {tr('overview.needsYou.reviewed')}
                      </Button>
                    )}
                    <Tip
                      content={
                        c.revertable
                          ? tr('overview.needsYou.workflowRevertTip')
                          : tr('overview.needsYou.workflowRevertBlockedTip')
                      }
                    >
                      <span className="inline-flex">
                        <Button
                          type="button"
                          variant="destructive"
                          size="xs"
                          disabled={settleWorkflow.isPending || !c.revertable}
                          onClick={() => settleWorkflow.mutate({ id: c.changeId, action: 'revert' })}
                        >
                          {tr('overview.needsYou.revert')}
                        </Button>
                      </span>
                    </Tip>
                  </span>
                </>
              }
            />
          ))}
          {stalled.map((s) => {
            const timeline = timelineFromActivity(s.activity, stallFor(s, now))
            return (
              <Row
                key={`s${s.ticketId}`}
                icon={<WorkMark timeline={timeline} now={now} />}
                title={
                  <Link
                    to="/projects/$id/features/$ticketId"
                    params={{ id: pid, ticketId: String(s.ticketId) }}
                    className="hover:underline"
                    onClick={() => dismiss(needKeys.stalled(s))}
                  >
                    <WorkLine
                      timeline={timeline}
                      now={now}
                      stage={stallStage(p.stages, s.status)}
                      variant="words"
                    />
                    {`: #${s.ticketId} ${s.title}`}
                  </Link>
                }
                meta={
                  <>
                    {s.parent && (
                      <span className="truncate">{tr('overview.laneOf', { id: s.parent.id })}</span>
                    )}
                    {s.lastAgent && (
                      <span className="min-w-0 wrap-anywhere">
                        {s.lastFrom === 'assignee' ? (
                          // No event named anyone: the assignee, which nobody signed in recorded, so no badge.
                          <span data-testid="last-assignee" className="font-medium">
                            {s.lastAgent}
                          </span>
                        ) : (
                          <ClaimedActor name={s.lastAgent} by={s.lastBy} />
                        )}
                      </span>
                    )}
                  </>
                }
              />
            )
          })}
          {waitingLong.map((w) => (
            <Row
              key={`wl${w.ticketId}`}
              icon={<Hourglass className="text-amber-600 dark:text-amber-400" />}
              title={
                <TicketLink
                  p={p}
                  id={w.ticketId}
                  title={w.title}
                  // One nobody has started has no summary to read: it opens on its title and its instructions.
                  hash={w.lane ? 'lanes' : w.review ? 'summary' : undefined}
                  onClick={() => openTicket(w.ticketId, needKeys.waitingLong(w))}
                />
              }
              {...stageAndWait(
                w.lane && <ItsLane pid={pid} lane={w.lane} />,
                <>
                  <Tip
                    content={tr('overview.needsYou.waitingDays', {
                      count: Math.floor(w.waitedMs / WAITING_DAY_MS),
                    })}
                  >
                    <span data-testid="waited" className="text-xs text-muted-foreground tabular-nums">
                      {workDuration(w.waitedMs, tr)}
                    </span>
                  </Tip>
                  <StageBadge p={p} status={w.status} />
                </>,
                <>
                  {w.parent && <span className="truncate">{tr('overview.laneOf', { id: w.parent.id })}</span>}
                  {carried.has(w.ticketId) ? (
                    <NewestPost th={carried.get(w.ticketId)!} timed={false} />
                  ) : (
                    w.lastSummary && (
                      <span className="min-w-0 break-words">
                        <Markdown inline>{w.lastSummary}</Markdown>
                      </span>
                    )
                  )}
                </>,
                !!w.parent || carried.has(w.ticketId) || !!w.lastSummary,
              )}
            />
          ))}
        </Rows>
      )}
    </Section>
  )
}

/**
 * Where a ticket's stage and its wait stand: at the end of the title's line, over what was said last. In a family's row
 * they are the lane's, so they follow its name on the line under the title.
 */
const stageAndWait = (lane: ReactNode, both: ReactNode, rest: ReactNode, hasRest: boolean) =>
  lane
    ? {
        meta: (
          <>
            {lane}
            {both}
            {rest}
          </>
        ),
      }
    : { side: both, meta: hasRest ? rest : undefined }

/** The newest word waiting on the human: who wrote it, how it starts, how many are new, and when unless the row says so. */
function NewestPost({
  th,
  timed = true,
}: {
  th: ProjectSummary['needsYou']['threads'][number]
  timed?: boolean
}) {
  const { t: tr } = useTranslation()
  return (
    <>
      <span className="min-w-0 break-words">
        {th.last.author}: <Markdown inline>{th.last.text}</Markdown>
      </span>
      {th.waiting > 1 && (
        <span className="shrink-0">{tr('overview.needsYou.newReplies', { count: th.waiting })}</span>
      )}
      {timed && <When at={th.last.createdAt} />}
    </>
  )
}

/**
 * The lane a family's row speaks of, before its stage and its wait: the row is titled by the ticket the lane is part
 * of, which can be in another stage.
 */
function ItsLane({ pid, lane }: { pid: string; lane: { id: number; title: string } }) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <Trans
        i18nKey="overview.itsLane"
        values={{ title: lane.title }}
        components={{
          lane: (
            <Link
              to="/projects/$id/features/$ticketId"
              params={{ id: pid, ticketId: String(lane.id) }}
              className="text-foreground hover:underline"
            />
          ),
        }}
      />
    </span>
  )
}

/**
 * Lost contact: the tickets whose agent's lease expired with its span still open, so the agent is
 * likely gone. Its own card, outside Needs you (that is the human's turn), longest silent first: the
 * server sorts them by their last signal, oldest first.
 */
function LostContact({ p, now }: CardProps) {
  const { t: tr } = useTranslation()
  const rows = p.lostContact
  return (
    <Section
      id={`${p.project.id}.lost`}
      icon={Unplug}
      title={tr('overview.lost.title')}
      count={rows.length}
      scroll
      className="lg:order-2"
    >
      {!rows.length ? (
        <Quiet>{tr('overview.lost.empty')}</Quiet>
      ) : (
        <Rows>
          {rows.map((l) => {
            const heard = l.lastWordAt ?? l.lastSignalAt
            return (
              <Row
                key={l.ticketId}
                icon={<Unplug className="text-rose-700 dark:text-rose-400" />}
                title={<TicketLink p={p} id={l.ticketId} title={l.title} />}
                meta={
                  <>
                    {l.parent && (
                      <span className="truncate">{tr('overview.laneOf', { id: l.parent.id })}</span>
                    )}
                    <span className="min-w-0 wrap-anywhere">{l.agent}</span>
                    <Tip
                      content={[
                        tr('overview.lost.lastHeardTip', { when: stamp(heard) }),
                        `${l.phase} · ${sinceClock(l.since, now)}`,
                      ].join('\n')}
                    >
                      <span data-testid="silent-for" className="tabular-nums">
                        {heardAgo(heard, now)}
                      </span>
                    </Tip>
                  </>
                }
              />
            )
          })}
        </Rows>
      )}
    </Section>
  )
}

/**
 * The newest thing an agent said on a ticket: the note of its last event, or its last progress post when that came
 * later. Two lines of it; all of it, with who said it and when, is in the tooltip.
 */
function LastSaid({ t }: { t: ProjectSummary['inProgress'][number] }) {
  const heard = t.activity?.lastHeard
  const note = heard?.note ? { text: heard.note, author: heard.agent, at: heard.at } : null
  const post = t.lastPost && { text: t.lastPost.text, author: t.lastPost.author, at: t.lastPost.createdAt }
  const said = note && post ? (note.at > post.at ? note : post) : (note ?? post)
  if (!said) return null
  return (
    <Tip
      interactive
      content={<Markdown inline>{`${said.text}\n— ${said.author}, ${ago(said.at)}`}</Markdown>}
    >
      <p data-testid="last-said" className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">
        <Markdown inline>{said.text}</Markdown>
      </p>
    </Tip>
  )
}

/**
 * The Overview's in-progress rows: the ticket, its state and who has it, what the agent last said, and how far it is.
 * The rest (the phase, since when, its lanes) is on the state's tooltip and on the ticket.
 */
export function InProgress({ p, now }: { p: ProjectSummary; now: number }) {
  const { t: tr } = useTranslation()
  const items = p.inProgress
  return (
    <Section
      id={`${p.project.id}.inProgress`}
      icon={Play}
      title={tr('overview.inProgress.title')}
      count={items.length}
      scroll
      className="lg:order-3"
    >
      {!items.length ? (
        <Quiet>{tr('overview.inProgress.empty')}</Quiet>
      ) : (
        <ul className="space-y-4">
          {items.map((t) => {
            const timeline = timelineFromActivity(t.activity, t.stalled ? stalledOf(p, t.id, now) : null)
            const asks = t.decisions > 0 || t.blockedNext
            return (
              <Row
                key={t.id}
                title={<TicketLink p={p} id={t.id} title={t.title} />}
                meta={
                  <div className="w-full min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <WorkLine
                        timeline={timeline}
                        now={now}
                        stage={stallStage(p.stages, t.status)}
                        told={asks || t.kind === 'blocked'}
                      />
                      <Who p={p} name={t.assignee} />
                      {t.decisions > 0 && <DecisionBadge n={t.decisions} />}
                      {t.blockedNext && <BlockedTasksBadge n={t.blockedTasks} />}
                      {/* What it waits for says more than the name of the stage it waits in. */}
                      {t.kind === 'blocked' && !asks && <StageBadge p={p} status={t.status} />}
                      {t.preview && (
                        <Tip content={tr('overview.previewOf', { workspace: t.preview.workspace })}>
                          <a
                            href={t.preview.url}
                            target="_blank"
                            rel="noreferrer"
                            className="-my-1 inline-flex items-center gap-1 py-1 text-foreground hover:underline"
                          >
                            <ExternalLink className="size-3" /> {tr('overview.preview')}
                          </a>
                        </Tip>
                      )}
                    </div>
                    <LastSaid t={t} />
                    {/* An empty bar says no more than no bar. */}
                    {t.rollup.done > 0 && <Progress rollup={t.rollup} />}
                  </div>
                }
              />
            )
          })}
        </ul>
      )}
    </Section>
  )
}

function DoneToday({ p }: { p: ProjectSummary }) {
  const { t: tr } = useTranslation()
  const { tickets, prs } = p.doneToday
  // A PR closed today with its ticket done today is one thing done: the ticket's row carries it.
  const done = new Set(tickets.map((t) => t.id))
  const own = prs.filter((pr) => !pr.tickets.some((t) => done.has(t.id)))
  return (
    <Section
      id={`${p.project.id}.doneToday`}
      icon={CheckCircle2}
      title={tr('overview.doneToday.title')}
      count={tickets.length + own.length}
      scroll
      className="lg:order-4"
    >
      {!tickets.length && !prs.length ? (
        <Quiet>{tr('overview.doneToday.empty')}</Quiet>
      ) : (
        <Rows>
          {tickets.map((t) => (
            <Row
              key={`t${t.id}`}
              icon={<CheckCircle2 className="text-emerald-600 dark:text-emerald-400" />}
              title={<TicketLink p={p} id={t.id} title={t.title} />}
              meta={
                <>
                  {t.parent && <span className="truncate">{tr('overview.laneOf', { id: t.parent.id })}</span>}
                  <DoneAt at={t.doneAt} by={t.assignee} />
                  {prs
                    .filter((pr) => pr.tickets.some((own) => own.id === t.id))
                    .map((pr) => (
                      <a
                        key={pr.id}
                        href={pr.url}
                        target="_blank"
                        rel="noreferrer"
                        className="hover:text-foreground hover:underline"
                      >
                        {tr('overview.pr', { number: pr.number })}
                      </a>
                    ))}
                </>
              }
            />
          ))}
          {own.map((pr) => (
            <Row
              key={`p${pr.id}`}
              icon={<GitPullRequest className="text-violet-600 dark:text-violet-400" />}
              title={
                <a href={pr.url} target="_blank" rel="noreferrer" className="hover:underline">
                  {tr('overview.prTitle', { number: pr.number, title: pr.title })}
                </a>
              }
              meta={
                <>
                  <Tip content={tr('overview.doneToday.closedTip')}>
                    <span>{clock(pr.closedAt)}</span>
                  </Tip>
                  {pr.repo && (
                    <Badge variant="secondary" className="-my-0.5">
                      {pr.repo}
                    </Badge>
                  )}
                  {pr.tickets.map((t) => (
                    <TicketLink key={t.id} p={p} id={t.id} title={t.title} />
                  ))}
                </>
              }
            />
          ))}
        </Rows>
      )}
      <Link
        to="/projects/$id/daily"
        params={{ id: String(p.project.id) }}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        {tr('overview.doneToday.all')} <ArrowRight className="size-3" />
      </Link>
    </Section>
  )
}

/** The hour it was done; who did it and the whole moment are in its tooltip. */
function DoneAt({ at, by }: { at: string; by: string }) {
  const { t: tr } = useTranslation()
  return (
    <Tip content={by ? tr('ticketPage.summaryBy', { name: by, when: stamp(at) }) : stamp(at)}>
      <span>{clock(at)}</span>
    </Tip>
  )
}

/** The summary carries every ticket from before today; Overview lists the Blocked and In review ones. */
const carriedOver = (p: ProjectSummary) => {
  const shown = carryingOverStages(p.stages)
  return p.carryingOver.filter((t) => shown.has(t.status))
}

function CarryingOver({ p, now }: CardProps) {
  const { t: tr } = useTranslation()
  const items = carriedOver(p)
  return (
    <Section
      id={`${p.project.id}.carryingOver`}
      icon={Clock}
      title={tr('overview.carryingOver.title')}
      count={items.length}
      className="lg:order-5 lg:col-span-full"
      scroll
    >
      {!items.length ? (
        <Quiet>{tr('overview.carryingOver.emptyShown')}</Quiet>
      ) : (
        <Rows>
          {items.map((t) => {
            const timeline = timelineFromActivity(t.activity, t.stalled ? stalledOf(p, t.id, now) : null)
            return (
              <Row
                key={t.id}
                title={<TicketLink p={p} id={t.id} title={t.title} />}
                side={
                  <>
                    <WorkLine
                      timeline={timeline}
                      now={now}
                      stage={stallStage(p.stages, t.status)}
                      told
                      more={tr('overview.carryingOver.startedTip', { when: stamp(t.since) })}
                      className="text-xs"
                    />
                    <StageBadge p={p} status={t.status} />
                  </>
                }
              />
            )
          })}
        </Rows>
      )}
    </Section>
  )
}

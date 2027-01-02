import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Flag,
  Hourglass,
  Loader2,
  MonitorSmartphone,
  Play,
  Plus,
  RotateCcw,
  Split,
  Undo2,
  Workflow,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { Pressed, previewActive } from '#/components/Preview'
import { TrashIcon } from '#/components/TrashIcon'
import { Arrowhead, Edge } from '#/components/WorkflowGraph'
import { Badge } from '#/components/ui/badge'
import { Button, buttonVariants } from '#/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '#/components/ui/dialog'
import { Tip } from '#/components/ui/tooltip'
import { nameParts } from '#/lib/actorName'
import { ApiError, errorMessage, post, put, type TicketFull } from '#/lib/api'
import {
  CHART_HASH,
  type ChartBox,
  type ChartMark,
  countBoxes,
  fits,
  MAX_BOXES,
  MAX_TITLE,
} from '#/lib/decisionChart'
import { ago } from '#/lib/format'
import { useFlip } from '#/lib/motion'
import { draftHref } from '#/lib/previewLinks'
import { useAnchor } from '#/lib/reveal'
import { projectTabSearch } from '#/lib/settingsTabs'
import { wasChangedMeanwhile } from '#/lib/sharedText'
import { cn } from '#/lib/utils'
import type { ChartView } from '#/server/decisionCharts'

/** A change of the chart, done to whatever the chart is once its turn comes; null when its box is gone by then. */
type Edit = (chart: ChartBox[]) => ChartBox[] | null
type Answer = { chart: ChartView }

/** A box being added: on the chart, and saved once it has its name. */
type Fresh = { id: string; after?: string; noOf?: string }
/** What a change was typed as: for its field to open again when it could not be saved. `fresh`: the box is new. */
type Typed = { id: string; title: string; fresh?: Fresh }
/** What the person typed that could not be saved, for the box it was typed in. */
type Unsaved = { id: string; title: string; now: string | null; by: string }

const plain = (chart: ChartView): ChartBox[] =>
  chart.boxes.map((b) => ({
    id: b.id,
    title: b.title,
    ...(b.no ? { no: { id: b.no.id, title: b.no.title } } : {}),
  }))
const titled = (chart: readonly ChartBox[], id: string) =>
  chart.flatMap((b) => (b.no ? [b, b.no] : [b])).find((b) => b.id === id)?.title
/** `from`: the title the person had before them. Another one there by now is someone's words, not theirs to replace. */
const rename =
  (id: string, title: string, from: string): Edit =>
  (chart) =>
    ![from, title].includes(titled(chart, id) ?? '')
      ? null
      : chart.map((b) =>
          b.id === id ? { ...b, title } : b.no?.id === id ? { ...b, no: { ...b.no, title } } : b,
        )
const without =
  (id: string) =>
  (chart: ChartBox[]): ChartBox[] =>
    chart
      .filter((b) => b.id !== id)
      .map((b): ChartBox => (b.no?.id === id ? { id: b.id, title: b.title } : b))
const moved =
  (id: string, by: number): Edit =>
  (chart) => {
    const at = chart.findIndex((b) => b.id === id)
    if (at < 0 || at + by < 0 || at + by >= chart.length) return null
    const next = [...chart]
    const [box] = next.splice(at, 1)
    next.splice(at + by, 0, box!)
    return fits(next) ? next : null
  }
const withBox =
  ({ id, after, noOf }: Fresh, title: string): Edit =>
  (chart) => {
    if (noOf)
      return chart.some((b) => b.no) || !chart.some((b) => b.id === noOf)
        ? null
        : chart.map((b) => (b.id === noOf ? { ...b, no: { id, title } } : b))
    const at = chart.findIndex((b) => b.id === after)
    // Its neighbour went meanwhile: before the end, where nothing it says is lost.
    const place = at < 0 ? chart.length - 1 : at + 1
    return [...chart.slice(0, place), { id, title }, ...chart.slice(place)]
  }
const newId = () => `p${Math.random().toString(36).slice(2, 10)}`

/**
 * The ticket's Decision chart: its button, and the window with the chart, its UI draft and the one Approve for both.
 * `t.chart` is read with the ticket, so what an agent changes comes in by itself. Each change is saved as it is made
 * and shown at once; changes are saved one after the other, each done to the chart as the board has it then.
 */
export function DecisionChart({
  t,
  software,
  closed,
}: {
  t: Pick<TicketFull, 'id' | 'projectId' | 'chart' | 'workspaces'>
  /** A project with a front end to make a UI draft in. */
  software: boolean
  /** Finished or archived: the chart shows what the ticket was meant to do, and stays as it is. */
  closed: boolean
}) {
  const { t: tr } = useTranslation()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const linked = useAnchor()?.hash === CHART_HASH
  const [open, setOpen] = useState(linked)
  // A link to it, followed while the ticket is on the page already.
  const [was, setWas] = useState(linked)
  if (was !== linked) {
    setWas(linked)
    if (linked) setOpen(true)
  }
  // What the board answered to the last change, until the ticket read holds it too: it takes the change's place in the
  // very render that drops the change, which would else be drawn twice, or not at all, for a moment.
  const [answered, setAnswered] = useState<ChartView | null>(null)
  const chart = answered && answered.version > (t.chart?.version ?? 0) ? answered : t.chart
  const drawn = chart !== null && chart.version > 0
  const url = `/api/tickets/${t.id}/chart`

  const [edits, setEdits] = useState<{ n: number; edit: Edit }[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [fresh, setFresh] = useState<Fresh | null>(null)
  const [unsaved, setUnsaved] = useState<Unsaved | null>(null)
  const nextEdit = useRef(1)
  const isOpen = useRef(open)
  useEffect(() => {
    isOpen.current = open
  }, [open])

  const select = (id: string | null, edit = false) => {
    setSelected(id)
    setEditing(edit)
  }

  // What the board answered last, for the next change in the row: newer than what this render was drawn from.
  const latest = useRef(chart)
  if (chart && (!latest.current || chart.version >= latest.current.version)) latest.current = chart
  const keep = (next: ChartView) => {
    latest.current = next
    qc.setQueriesData<TicketFull>({ queryKey: ['ticket', String(t.id)] }, (old) =>
      old && 'lanes' in old ? { ...old, chart: next } : old,
    )
  }
  /** Read again: the ticket with its stage and posts, and the lists that say what waits. */
  const readAgain = () => {
    void qc.invalidateQueries({ queryKey: ['summary'] })
    return qc.invalidateQueries({ queryKey: ['ticket', String(t.id)] })
  }
  // One at a time and in order: a change waits for the one before it, and an approval for them all.
  const scope = { id: `chart-${t.id}` }
  const quiet = () => qc.cancelQueries({ queryKey: ['ticket', String(t.id)] })

  const drop = (n: number) => setEdits((list) => list.filter((x) => x.n !== n))
  const save = useMutation({
    scope,
    mutationFn: async ({ edit }: { n: number; edit: Edit; typed?: Typed }) => {
      await quiet()
      const now = latest.current
      const next = edit(now ? plain(now) : [])
      if (!next) throw new ApiError(tr('decisionChart.clash'), 409, 'changed-meanwhile')
      return put<Answer>(url, { version: now?.version ?? 0, boxes: next })
    },
    onSuccess: ({ chart: next }, { n }) => {
      setAnswered(next)
      drop(n)
      const first = !latest.current || latest.current.version === 0
      const approved = latest.current?.approval.state !== next.approval.state
      keep(next)
      if (first || approved) void readAgain()
    },
    onError: async (err, { n, typed }) => {
      const clash = wasChangedMeanwhile(err)
      await readAgain()
      const now = qc.getQueryData<TicketFull>(['ticket', String(t.id), false])?.chart ?? null
      if (now) latest.current = now
      drop(n)
      // What was typed is never lost: it is back in its field, with what the box is called now.
      const there = typed && now ? titled(plain(now), typed.id) : undefined
      const added = typed?.fresh && now ? withBox(typed.fresh, typed.title)(plain(now)) : null
      const back = there !== undefined || (added !== null && countBoxes(added) <= MAX_BOXES)
      if (typed && back) {
        if (there === undefined) setFresh(typed.fresh!)
        setUnsaved({
          id: typed.id,
          title: typed.title,
          now: clash && there !== undefined ? there : null,
          by: now!.updatedBy,
        })
        select(typed.id, true)
      }
      // The window was closed meanwhile: its field is not there to say it.
      const unseen = !back || !isOpen.current
      if (!clash || unseen)
        toast.error(
          clash ? tr('decisionChart.clash') : errorMessage(err),
          typed && unseen ? { description: typed.title } : undefined,
        )
    },
  })
  const change = (edit: Edit, typed?: Typed) => {
    const n = nextEdit.current++
    setEdits((list) => [...list, { n, edit }])
    save.mutate({ n, edit, typed })
  }
  /** Undo, Approve, asking for something: one press, one answer. */
  const act = useMutation({
    scope,
    mutationFn: async (what: Act) => {
      await quiet()
      switch (what) {
        case 'undo':
          return post<Answer>(`${url}/undo`)
        case 'approve':
          return put<Answer>(`${url}/approval`, {
            approved: true,
            version: chart!.version,
            draftAt: chart!.draft.at,
          })
        case 'withdraw':
          return put<Answer>(`${url}/approval`, { approved: false })
        case 'skip':
          return post<Answer>(`${url}/skip-draft`)
        default:
          return post<Answer>(`${url}/ask`, { for: what })
      }
    },
    onSuccess: ({ chart: next }) => keep(next),
    onError: (err, what) =>
      toast.error(
        wasChangedMeanwhile(err)
          ? tr(what === 'approve' ? 'decisionChart.lookAgain' : 'decisionChart.clash')
          : errorMessage(err),
      ),
    onSettled: readAgain,
  })
  const busy = (what: Act) => act.isPending && act.variables === what

  const saved = drawn ? plain(chart) : []
  const settled = edits.reduce((now, { edit }) => edit(now) ?? now, saved)
  const shown = (fresh && withBox(fresh, tr('decisionChart.newBox'))(settled)) || settled
  const marks = new Map(
    (chart?.boxes ?? []).flatMap((b) =>
      [b, ...(b.no ? [b.no] : [])].flatMap((s): [string, ChartMark][] =>
        s.mark && s.title === titled(settled, s.id) ? [[s.id, s.mark]] : [],
      ),
    ),
  )
  /** Nobody builds it, and the board starts nobody by itself. */
  const nobody = chart !== null && !chart.starts && !chart.building
  const waits = drawn && !closed && chart.approval.state !== 'approved'

  /** A title's field is left. `from`: the title it opened with, whatever the box has come to be called since. */
  const finish = (id: string, title: string, how: Done, from: string) => {
    const mine = fresh?.id === id ? fresh : null
    const refused = unsaved?.id === id && unsaved.now !== null
    setFresh(null)
    setUnsaved(null)
    if (mine && how !== 'escape') {
      const name = title || tr('decisionChart.newBox')
      change(withBox(mine, name), { id, title: name, fresh: mine })
    } else if (!mine && how !== 'escape' && title && title !== from) {
      // Someone else named it meanwhile, and the person saw that: only Enter puts their own in its place.
      if (refused && how === 'blur') toast.error(tr('decisionChart.clash'), { description: title })
      else change(rename(id, title, from), { id, title })
    }
    if (how === 'escape') select(null)
    else select(id)
  }
  const begin = (next: Fresh) => {
    setFresh(next)
    select(next.id, true)
  }

  // The first look: whatever an agent changes from now on is marked.
  const firstLook = open && drawn && !chart.seen
  const seenVersion = chart?.version
  useEffect(() => {
    if (!firstLook) return
    post<Answer>(`${url}/seen`, { version: seenVersion })
      .then((r) => keep(r.chart))
      .catch(() => {})
    // Once per first look, not again for each render that comes before the answer.
  }, [firstLook])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) return
        if (linked) void navigate({ to: '.', search: true, hash: '', replace: true, resetScroll: false })
        // Closed: what was marked has been looked at.
        if (chart && (chart.removed.length > 0 || marks.size > 0))
          post<Answer>(`${url}/seen`, { version: chart.version })
            .then((r) => keep(r.chart))
            .catch(() => {})
        setFresh(null)
        setUnsaved(null)
        select(null)
      }}
    >
      <Tip content={tr(waits ? 'decisionChart.waits' : 'decisionChart.title')}>
        <DialogTrigger render={<ChartButton />}>
          <Workflow /> <span className="max-sm:sr-only">{tr('decisionChart.title')}</span>
          {waits && (
            <>
              <span
                aria-hidden
                data-slot="chart-waits"
                className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-amber-500"
              />
              <span className="sr-only">{tr('decisionChart.waits')}</span>
            </>
          )}
        </DialogTrigger>
      </Tip>
      <DialogContent
        data-testid="decision-chart"
        className="flex h-[min(52rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none sm:max-w-4xl"
      >
        <div className="flex min-h-12 shrink-0 items-center gap-2 border-b pr-11 pl-4">
          <DialogTitle>{tr('decisionChart.title')}</DialogTitle>
          <InfoTip
            label={tr('infoTip.about', { name: tr('decisionChart.title') })}
            text={
              <>
                {tr(closed ? 'decisionChart.aboutClosed' : 'decisionChart.about', { boxes: MAX_BOXES })}
                {drawn && (
                  <span className="mt-1 block">
                    {tr('decisionChart.changedBy', {
                      name: nameParts(chart.updatedBy).leaf,
                      when: ago(chart.updatedAt),
                    })}
                  </span>
                )}
              </>
            }
          />
          {drawn && !closed && (chart.canUndo || edits.length > 0) && (
            <Tip content={tr('decisionChart.undo')}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label={tr('decisionChart.undo')}
                pending={act.isPending}
                onClick={() => {
                  select(null)
                  act.mutate('undo')
                }}
              >
                <Undo2 />
              </Button>
            </Tip>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-muted/30 px-2 py-5">
          {shown.length === 0 ? (
            <NoChart
              chart={chart}
              projectId={t.projectId}
              closed={closed}
              busy={act.isPending || save.isPending}
              onAsk={() => act.mutate('chart')}
              onDraw={() =>
                change(() => [
                  { id: newId(), title: tr('decisionChart.firstBox') },
                  { id: newId(), title: tr('decisionChart.lastBox') },
                ])
              }
            />
          ) : (
            <>
              {drawn && chart.removed.length > 0 && (
                <ul className="mx-auto mb-5 w-full max-w-2xl space-y-1 px-6 text-center text-xs text-muted-foreground">
                  {chart.removed.map((r) => (
                    <li key={`${r.version}:${r.title}`} className="wrap-anywhere">
                      {tr('decisionChart.removedBy', { name: nameParts(r.by).leaf })} <del>{r.title}</del>
                    </li>
                  ))}
                </ul>
              )}
              <Chart
                chart={shown}
                marks={marks}
                fixed={closed}
                full={countBoxes(shown) >= MAX_BOXES}
                selected={selected}
                editing={editing}
                unsaved={unsaved}
                onSelect={select}
                onChange={change}
                onBegin={begin}
                onDone={finish}
              />
            </>
          )}
        </div>

        {drawn && (
          <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t bg-muted/50 px-4 py-2.5">
            {(software || chart.screen) && (
              <DraftStatus
                chart={chart}
                projectId={t.projectId}
                workspaces={t.workspaces}
                closed={closed}
                busy={busy}
                pending={act.isPending}
                onAct={(what) => act.mutate(what)}
                onStarted={readAgain}
              />
            )}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              {chart.approval.state === 'approved' && edits.length === 0 ? (
                <>
                  <p role="status" className="flex min-w-0 items-center gap-1.5 font-medium">
                    <CircleCheck
                      className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                      aria-hidden
                    />
                    {closed
                      ? tr('decisionChart.approvedBy', {
                          name: chart.approval.by,
                          when: ago(chart.approval.at!),
                        })
                      : tr(nobody ? 'decisionChart.approvedWaits' : 'decisionChart.approved')}
                  </p>
                  {!closed && nobody && (
                    <InfoTip
                      label={tr('infoTip.about', { name: tr('decisionChart.approve') })}
                      text={<NobodyStarts projectId={t.projectId} />}
                    />
                  )}
                  {!closed && (
                    <Tip content={tr('decisionChart.undoApproval')}>
                      <Button
                        variant="outline"
                        pending={act.isPending}
                        onClick={() => act.mutate('withdraw')}
                      >
                        <Pressed busy={busy('withdraw')} icon={Undo2} /> {tr('decisionChart.undo')}
                      </Button>
                    </Tip>
                  )}
                </>
              ) : closed ? (
                <p className="text-muted-foreground">{tr('decisionChart.neverApproved')}</p>
              ) : (
                <>
                  <p role="status" className="min-w-0 text-xs text-muted-foreground empty:hidden">
                    {chart.approval.state !== 'open' && tr('decisionChart.again')}
                  </p>
                  <InfoTip
                    label={tr('infoTip.about', { name: tr('decisionChart.approve') })}
                    text={tr(chart.screen ? 'decisionChart.approveAbout' : 'decisionChart.approveAboutChart')}
                  />
                  <Button
                    disabled={(chart.screen && chart.draft.state !== 'ready') || edits.length > 0}
                    pending={act.isPending}
                    onClick={() => {
                      select(null)
                      act.mutate('approve')
                    }}
                  >
                    {busy('approve') && <Loader2 className="animate-spin" />} {tr('decisionChart.approve')}
                  </Button>
                </>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

type Act = 'undo' | 'approve' | 'withdraw' | 'skip' | 'chart' | 'draft'
type Done = 'enter' | 'escape' | 'blur'

/** Room at the end of the title for the button, on a phone. */
export const CHART_ROOM = 'max-sm:pr-9'

/**
 * The button on the ticket. On a phone it is its icon alone, at the end of the title (CHART_ROOM): the header stays on
 * screen over the page there, and beside the other controls the button would cost it a row. Its dot takes no room, so the header is the same width with and without it.
 */
const ChartButton = ({ className, ...props }: React.ComponentProps<typeof Button>) => (
  <Button
    variant="outline"
    size="sm"
    className={cn('relative max-sm:absolute max-sm:top-6 max-sm:right-0 max-sm:size-7 max-sm:p-0', className)}
    {...props}
  />
)

/** Its place in the header of a ticket that is still on its way. */
export function ChartButtonPlace() {
  const { t } = useTranslation()
  return (
    <ChartButton tabIndex={-1}>
      <Workflow /> <span className="max-sm:sr-only">{t('decisionChart.title')}</span>
    </ChartButton>
  )
}

/** Why what was asked or approved waits, with the way to have the board start an agent for it. */
function NobodyStarts({ projectId }: { projectId: number }) {
  return (
    <Trans
      i18nKey="decisionChart.nobodyStarts"
      components={{
        settings: (
          <Link
            to="/settings"
            search={projectTabSearch(String(projectId))}
            hash="resume"
            className="underline hover:text-foreground"
          />
        ),
      }}
    />
  )
}

/** No chart yet: what goes here, and the two ways to one. Asked for: that an agent is on it. */
function NoChart({
  chart,
  projectId,
  closed,
  busy,
  onAsk,
  onDraw,
}: {
  chart: ChartView | null
  projectId: number
  closed: boolean
  busy: boolean
  onAsk: () => void
  onDraw: () => void
}) {
  const { t } = useTranslation()
  const asked = chart?.asked
  const waiting = asked && !asked.silent
  return (
    <div
      data-slot="empty"
      className="motion-arrive mx-auto flex w-full max-w-md flex-col items-center gap-4 rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground"
    >
      <p role="status" className="flex items-center gap-2 wrap-anywhere">
        {waiting &&
          (chart.starts ? (
            <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
          ) : (
            <Hourglass className="size-4 shrink-0" aria-hidden />
          ))}
        {closed
          ? t('decisionChart.none')
          : waiting
            ? t(chart.starts ? 'decisionChart.asked' : 'decisionChart.askedWaits')
            : asked
              ? t('decisionChart.silent')
              : chart?.askError
                ? t('decisionChart.notStarted', { reason: chart.askError })
                : t('decisionChart.empty')}
      </p>
      {waiting && !chart.starts && (
        <p className="text-xs">
          <NobodyStarts projectId={projectId} />
        </p>
      )}
      {!closed && !waiting && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button pending={busy} onClick={onAsk}>
            {t(asked || chart?.askError ? 'decisionChart.askAgain' : 'decisionChart.ask')}
          </Button>
          <Button variant="outline" pending={busy} onClick={onDraw}>
            {t('decisionChart.draw')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** The UI draft: what it is doing, its link once there is one, and the way on when there is none. */
function DraftStatus({
  chart,
  projectId,
  workspaces,
  closed,
  busy,
  pending,
  onAct,
  onStarted,
}: {
  chart: ChartView
  projectId: number
  workspaces: TicketFull['workspaces']
  closed: boolean
  busy: (what: Act) => boolean
  pending: boolean
  onAct: (what: Act) => void
  onStarted: () => Promise<unknown>
}) {
  const { t } = useTranslation()
  const { draft, asked, askError } = chart
  // The ticket's preview: the one that runs, else the one that could.
  const place =
    workspaces.find((w) => previewActive(w.managedPreview)) ??
    workspaces.find((w) => w.managedPreview ?? w.previewUrl)
  const run = place?.managedPreview ?? null
  const start = useMutation({
    mutationFn: () => post(`/api/workspaces/${place!.id}/preview/start`),
    onSuccess: onStarted,
    onError: (err) => toast.error(errorMessage(err)),
  })
  const waiting = asked?.for === 'draft' && !asked.silent
  const state = !chart.screen
    ? 'left'
    : waiting
      ? 'asked'
      : draft.state === 'making' && draft.silent
        ? 'silent'
        : draft.state === 'none' && askError
          ? 'failed'
          : draft.state
  const behind = state === 'ready' && !closed && draft.version < chart.version
  const reason = state === 'failed' ? draft.reason || askError : behind ? t('decisionChart.draft.behind') : ''
  const href = state === 'ready' ? draftHref(run, place?.previewUrl, draft.page) : null
  const starting = previewActive(run) && run!.status !== 'running'
  // Finished, or gone without: only a draft that can still be opened is worth a word.
  if (closed && !href) return null
  return (
    <section aria-label={t('decisionChart.uiDraft')} className="flex min-h-8 min-w-0 items-center gap-2">
      {state === 'asked' && !chart.starts ? (
        <Hourglass className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      ) : state === 'making' || state === 'asked' ? (
        <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : state === 'failed' || state === 'silent' ? (
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
      ) : (
        <MonitorSmartphone
          className={cn(
            'size-4 shrink-0',
            state === 'ready' ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground',
          )}
          aria-hidden
        />
      )}
      <p role="status" className={cn('min-w-0', state === 'left' ? 'text-muted-foreground' : 'font-medium')}>
        {t(`decisionChart.draft.${state === 'asked' && !chart.starts ? 'askedWaits' : state}`)}
        {reason && <span className="block text-xs font-normal text-muted-foreground">{reason}</span>}
      </p>
      {(state === 'making' || state === 'none' || state === 'asked') && (
        <InfoTip
          label={t('infoTip.about', { name: t('decisionChart.uiDraft') })}
          text={
            state === 'asked' && !chart.starts ? (
              <NobodyStarts projectId={projectId} />
            ) : (
              t(state === 'making' ? 'decisionChart.draft.makingAbout' : 'decisionChart.draft.noneAbout')
            )
          }
        />
      )}
      {href ? (
        <a href={href} target="_blank" rel="noreferrer" className={buttonVariants({ variant: 'outline' })}>
          <ExternalLink /> {t('decisionChart.draft.open')}
        </a>
      ) : (
        // The board stopped its preview meanwhile (it does when it restarts): one press brings it back.
        state === 'ready' &&
        place && (
          <Button variant="outline" pending={starting || start.isPending} onClick={() => start.mutate()}>
            <Pressed busy={starting || start.isPending} icon={Play} />{' '}
            {t(starting ? 'decisionChart.draft.starting' : 'decisionChart.draft.start')}
          </Button>
        )
      )}
      {behind && (
        <Tip content={t('decisionChart.draft.renew')}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('decisionChart.draft.renew')}
            pending={pending}
            onClick={() => onAct('draft')}
          >
            <Pressed busy={busy('draft')} icon={RotateCcw} />
          </Button>
        </Tip>
      )}
      {!closed && (state === 'failed' || state === 'silent' || state === 'none' || state === 'left') && (
        <Button
          variant={state === 'left' ? 'ghost' : 'outline'}
          pending={pending}
          onClick={() => onAct('draft')}
        >
          {state === 'failed' || state === 'silent' ? (
            <Pressed busy={busy('draft')} icon={RotateCcw} />
          ) : (
            busy('draft') && <Loader2 className="animate-spin" />
          )}{' '}
          {t(
            state === 'failed' || state === 'silent'
              ? 'decisionChart.draft.retry'
              : 'decisionChart.draft.ask',
          )}
        </Button>
      )}
      {!closed && (state === 'failed' || state === 'silent' || state === 'none') && (
        <Button variant="ghost" pending={pending} onClick={() => onAct('skip')}>
          {t('decisionChart.draft.skip')}
        </Button>
      )}
    </section>
  )
}

/** The line a No takes back up to its question, right of both boxes. */
const BACK = 'pointer-events-none absolute right-2 w-4 border-muted-foreground/70'

function Chart({
  chart,
  marks,
  fixed,
  full,
  selected,
  editing,
  unsaved,
  onSelect,
  onChange,
  onBegin,
  onDone,
}: {
  chart: ChartBox[]
  marks: ReadonlyMap<string, ChartMark>
  /** Only to read. */
  fixed: boolean
  full: boolean
  selected: string | null
  editing: boolean
  unsaved: Unsaved | null
  onSelect: (id: string | null, edit?: boolean) => void
  onChange: (edit: Edit) => void
  onBegin: (box: Fresh) => void
  onDone: (id: string, title: string, how: Done, from: string) => void
}) {
  const { t } = useTranslation()
  const root = useRef<HTMLOListElement>(null)
  const order = chart.map((b) => b.id).join()
  useFlip(root, order)

  // A moved box is put back in the page, which drops its focus: the arrow that moved it keeps it.
  const pressed = useRef<{ tool: string } | { box: string } | null>(null)
  const steps = chart.map((b) => `${b.id}/${b.no?.id ?? ''}`).join()
  useEffect(() => {
    const at = pressed.current
    if (!at) return
    pressed.current = null
    const find = (query: string) => root.current?.querySelector<HTMLElement>(query)
    const next =
      'box' in at
        ? find(`[data-box="${at.box}"] button`)
        : (find(`[data-tool="${at.tool}"]:not(:disabled)`) ?? find('[data-tool]:not(:disabled)'))
    next?.focus()
  }, [steps])

  const shared = (box: ChartBox) => ({
    box,
    mark: marks.get(box.id),
    fixed,
    selected: selected === box.id,
    editing: editing && selected === box.id,
    unsaved: unsaved?.id === box.id ? unsaved : null,
    onSelect,
    onDone: (title: string, how: Done, from: string) => onDone(box.id, title, how, from),
  })
  const remove = (id: string) => {
    // The box is gone, and with it the button that was pressed: on to the box after it, or before it.
    const at = chart.findIndex((b) => b.id === id || b.no?.id === id)
    const near = chart[at]!.id === id ? (chart[at + 1] ?? chart[at - 1]) : chart[at]
    if (near) pressed.current = { box: near.id }
    onSelect(null)
    const title = titled(chart, id)
    // Not one that someone gave another name meanwhile: that is not the box the person took out.
    onChange((now) => (titled(now, id) === title && fits(without(id)(now)) ? without(id)(now) : null))
  }

  return (
    <ol ref={root} aria-label={t('decisionChart.title')} className="mx-auto flex w-full max-w-2xl flex-col">
      {chart.map((box, i) => {
        const next = chart[i + 1]
        const canMove = (by: number) => moved(box.id, by)(chart) !== null
        const move = (by: number, tool: string) => {
          pressed.current = { tool }
          onChange(moved(box.id, by))
        }
        return (
          <li key={box.id} data-flip={box.id}>
            <div className="relative px-6">
              <Box
                {...shared(box)}
                look={i === 0 ? 'start' : !next ? 'end' : box.no ? 'question' : 'step'}
                tools={
                  <>
                    <Tool
                      name="up"
                      label={t('decisionChart.up')}
                      disabled={!canMove(-1)}
                      onClick={() => move(-1, 'up')}
                    >
                      <ArrowUp />
                    </Tool>
                    <Tool
                      name="down"
                      label={t('decisionChart.down')}
                      disabled={!canMove(1)}
                      onClick={() => move(1, 'down')}
                    >
                      <ArrowDown />
                    </Tool>
                    <Tool
                      name="add"
                      label={full ? t('decisionChart.full', { boxes: MAX_BOXES }) : t('decisionChart.add')}
                      disabled={full}
                      onClick={() => onBegin({ id: newId(), after: box.id })}
                    >
                      <Plus />
                    </Tool>
                    {i > 0 && next && !chart.some((b) => b.no) && (
                      <Tool
                        name="split"
                        label={t('decisionChart.split')}
                        disabled={full}
                        onClick={() => onBegin({ id: newId(), noOf: box.id })}
                      >
                        <Split className="rotate-180" />
                      </Tool>
                    )}
                    <Tool
                      name="remove"
                      label={t('decisionChart.remove')}
                      disabled={!fits(without(box.id)(chart))}
                      onClick={() => remove(box.id)}
                    >
                      <TrashIcon />
                    </Tool>
                  </>
                }
              />
              {box.no && (
                <span
                  aria-hidden
                  className={cn(BACK, 'top-1/2 bottom-0 rounded-tr-lg border-t-2 border-r-2')}
                >
                  <span className="absolute -top-[4.5px] -left-1 rotate-90 text-muted-foreground">
                    <Arrowhead />
                  </span>
                </span>
              )}
            </div>
            {box.no && (
              <div className="relative grid grid-cols-2 text-muted-foreground/70">
                {/* From the question to both sides. */}
                <span aria-hidden className="absolute top-0 left-1/2 h-3 w-0.5 -translate-x-1/2 bg-current" />
                <span aria-hidden className="absolute top-3 right-1/4 left-1/4 h-0.5 bg-current" />
                <div className="relative">
                  <span
                    aria-hidden
                    className="absolute top-3 bottom-0 left-1/2 w-0.5 -translate-x-1/2 bg-current"
                  />
                  <Answer>{t('decisionChart.yes')}</Answer>
                </div>
                <div className="relative pb-3">
                  <span
                    aria-hidden
                    className="absolute top-3 left-1/2 flex h-11 -translate-x-1/2 flex-col items-center"
                  >
                    <span className="w-0.5 flex-1 bg-current" />
                    <Arrowhead />
                  </span>
                  <Answer>{t('decisionChart.no')}</Answer>
                  <span aria-hidden className={cn(BACK, 'top-0 h-14 border-r-2')} />
                  <div className="relative mt-14 pr-6 text-foreground">
                    <Box
                      {...shared(box.no)}
                      look="step"
                      tools={
                        <Tool
                          name="remove"
                          label={t('decisionChart.removeSplit')}
                          onClick={() => remove(box.no!.id)}
                        >
                          <TrashIcon />
                        </Tool>
                      }
                    />
                    <span
                      aria-hidden
                      className={cn(BACK, 'top-0 bottom-1/2 rounded-br-lg border-r-2 border-b-2')}
                    />
                    <span className="sr-only">{t('decisionChart.back')}</span>
                  </div>
                </div>
                {/* Yes comes back to the middle, to the next box. */}
                <span aria-hidden className="absolute bottom-0 left-1/4 h-0.5 w-1/4 bg-current" />
              </div>
            )}
            {next && <Edge from={box.id} to={next.id} />}
          </li>
        )
      })}
    </ol>
  )
}

/** Yes or No, on its line. */
function Answer({ children }: { children: ReactNode }) {
  return (
    <span className="absolute top-5 left-1/2 z-[1] -translate-x-1/2 rounded-full border bg-background px-2 text-xs leading-5 font-medium text-foreground">
      {children}
    </span>
  )
}

function Tool({
  name,
  label,
  children,
  ...props
}: { name: string; label: string; children: ReactNode } & React.ComponentProps<typeof Button>) {
  return (
    <Tip content={label}>
      <Button
        data-tool={name}
        variant="ghost"
        size="icon"
        className="text-muted-foreground max-sm:size-10"
        aria-label={label}
        {...props}
      >
        {children}
      </Button>
    </Tip>
  )
}

const LOOK = {
  start: 'rounded-3xl border-2 border-primary',
  step: 'rounded-xl',
  question: 'rounded-xl border-2 border-dashed border-sky-600 dark:border-sky-400',
  end: 'rounded-3xl border-primary bg-primary text-primary-foreground',
}

const FACE = 'flex min-h-11 w-full items-center justify-center gap-2 px-4 py-2 leading-snug'

/** One box: its title. A click selects it and opens the title for a new name, with what else can be done to it below. */
function Box({
  box,
  mark,
  look,
  fixed,
  selected,
  editing,
  unsaved,
  onSelect,
  onDone,
  tools,
}: {
  box: ChartBox
  mark?: ChartMark
  look: keyof typeof LOOK
  fixed: boolean
  selected: boolean
  editing: boolean
  unsaved: Unsaved | null
  onSelect: (id: string | null, edit?: boolean) => void
  onDone: (title: string, how: Done, from: string) => void
  tools: ReactNode
}) {
  const { t } = useTranslation()
  const button = useRef<HTMLButtonElement>(null)
  // The name was typed: the focus goes back to the box, not to the page.
  const back = useRef(false)
  useEffect(() => {
    if (editing || !back.current) return
    back.current = false
    button.current?.focus()
  }, [editing])
  const Icon = look === 'start' ? Play : look === 'end' ? Flag : null
  // Being changed, the end is a plain box: the field and the tools read on the card's own colours.
  const onCard = look === 'end' && selected
  const said =
    mark &&
    (mark.was
      ? t('decisionChart.markWas', { name: nameParts(mark.by).leaf, title: mark.was })
      : t('decisionChart.markBy', { name: nameParts(mark.by).leaf }))
  const face = (
    <>
      {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
      {(look === 'start' || look === 'end') && <span className="sr-only">{t(`decisionChart.${look}`)}</span>}
      <span className="min-w-0 wrap-anywhere">{box.title}</span>
      {mark && <span className="sr-only">{`${t(`decisionChart.mark.${mark.kind}`)}. ${said}`}</span>}
    </>
  )
  return (
    <div
      data-box={box.id}
      className={cn(
        'relative border bg-card text-center text-sm font-medium shadow-xs transition-colors',
        LOOK[look],
        onCard && 'bg-card text-foreground',
        selected && 'border-solid border-ring ring-3 ring-ring/50',
      )}
    >
      {mark && (
        <Tip content={said}>
          <Badge className="absolute -top-2.5 right-3 z-[2] bg-amber-500 text-black">
            {t(`decisionChart.mark.${mark.kind}`)}
          </Badge>
        </Tip>
      )}
      {editing ? (
        <TitleField
          key={unsaved?.title}
          value={unsaved?.title ?? box.title}
          from={unsaved?.now ?? box.title}
          note={
            unsaved &&
            (unsaved.now === null
              ? t('decisionChart.notSaved')
              : t('decisionChart.renamed', { name: nameParts(unsaved.by).leaf, title: unsaved.now }))
          }
          onDone={(title, how, from) => {
            back.current = how !== 'blur'
            onDone(title, how, from)
          }}
        />
      ) : fixed ? (
        <p className={FACE}>{face}</p>
      ) : (
        <button
          ref={button}
          type="button"
          aria-pressed={selected}
          onClick={() => onSelect(box.id, true)}
          className={cn(
            FACE,
            // Outside the card's own border, which is as thick on the first box and would hide it.
            'rounded-[inherit] hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          )}
        >
          {face}
        </button>
      )}
      {selected && <div className="motion-fade flex justify-center gap-1 px-1 pb-1.5">{tools}</div>}
    </div>
  )
}

function TitleField({
  value,
  from,
  note,
  onDone,
}: {
  value: string
  /** What the box is called as the field opens. */
  from: string
  /** Why the title is still here: it was not saved. */
  note: string | null
  onDone: (title: string, how: Done, from: string) => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(value)
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  // The box may get another name while the person types: theirs is a change of the one they saw.
  const opened = useRef(from)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const finish = (how: Done) => {
    if (done.current) return
    done.current = true
    onDone(how === 'escape' ? value : text.trim(), how, opened.current)
  }
  return (
    <>
      <textarea
        ref={field}
        rows={1}
        maxLength={MAX_TITLE}
        aria-label={t('decisionChart.name')}
        value={text}
        onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
        onBlur={(e) => {
          // The person went to another window of the machine, not elsewhere on the page: the field is still theirs.
          if (document.activeElement !== e.currentTarget) finish('blur')
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            finish('enter')
          } else if (e.key === 'Escape') {
            // Leaves the field, not the window.
            e.preventDefault()
            e.stopPropagation()
            finish('escape')
          }
        }}
        className="block field-sizing-content min-h-11 w-full resize-none bg-transparent px-4 py-3 text-center leading-snug outline-none focus-visible:ring-0 max-md:text-base"
      />
      {note && (
        <p
          role="alert"
          className="px-4 pb-2 text-xs font-normal text-amber-700 wrap-anywhere dark:text-amber-400"
        >
          {note}
        </p>
      )}
    </>
  )
}

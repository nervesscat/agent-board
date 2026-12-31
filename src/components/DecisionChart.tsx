import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Flag,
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
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { TrashIcon } from '#/components/TrashIcon'
import { Arrowhead, Edge } from '#/components/WorkflowGraph'
import { Badge } from '#/components/ui/badge'
import { Button, buttonVariants } from '#/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '#/components/ui/dialog'
import { Tip } from '#/components/ui/tooltip'
import {
  type ChartBox,
  DRAFT_MS,
  type DraftState,
  EXAMPLE_CHART,
  MAX_BOXES,
  MAX_TITLE,
} from '#/lib/decisionChartDraft'
import { useFlip } from '#/lib/motion'
import { cn } from '#/lib/utils'

const countOf = (chart: ChartBox[]) => chart.reduce((n, b) => n + (b.no ? 2 : 1), 0)
/** A question is never the first or the last box: it needs a way in and a way on. */
const fits = (chart: ChartBox[]) => chart.length >= 2 && !chart[0]!.no && !chart.at(-1)!.no
const patchBox = (chart: ChartBox[], id: string, patch: Partial<ChartBox>) =>
  chart.map((b) =>
    b.id === id ? { ...b, ...patch } : b.no?.id === id ? { ...b, no: { ...b.no, ...patch } } : b,
  )
const without = (chart: ChartBox[], id: string) =>
  chart
    .filter((b) => b.id !== id)
    .map((b): ChartBox => (b.no?.id === id ? { id: b.id, title: b.title, mark: b.mark } : b))
const swapped = (chart: ChartBox[], at: number, by: number) => {
  const next = [...chart]
  const [box] = next.splice(at, 1)
  next.splice(at + by, 0, box!)
  return next
}
const seen = (chart: ChartBox[]) =>
  chart.map((b) => ({ ...b, mark: undefined, no: b.no && { ...b.no, mark: undefined } }))

/**
 * A CLICKABLE DRAFT: the ticket's Decision chart button and its window. All of it lives in the page's memory, starts
 * from made-up data (src/lib/decisionChartDraft.ts) and is gone with a reload; no agent is asked and nothing is saved.
 */
export function DecisionChart() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [chart, setChart] = useState(EXAMPLE_CHART)
  const [history, setHistory] = useState<ChartBox[][]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<DraftState>('making')
  const [approval, setApproval] = useState<'open' | 'approved' | 'again'>('open')
  const nextId = useRef(1)

  // The pretended work: the draft is ready some seconds after it was started, seen or not.
  const started = useRef(false)
  if (open) started.current = true
  useEffect(() => {
    if (!started.current || draft !== 'making') return
    const timer = setTimeout(() => setDraft('ready'), DRAFT_MS)
    return () => clearTimeout(timer)
  }, [open, draft])

  const reopen = () => setApproval((a) => (a === 'approved' ? 'again' : a))
  const change = (next: ChartBox[]) => {
    setHistory((h) => [...h, chart])
    setChart(next)
    reopen()
  }
  const select = (id: string | null, edit = false) => {
    setSelected(id)
    setEditing(edit)
  }
  const undo = () => {
    const last = history.at(-1)
    if (!last) return
    setChart(last)
    setHistory(history.slice(0, -1))
    select(null)
    reopen()
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) return
        // Closed: what was marked has been looked at.
        setChart(seen)
        select(null)
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <Workflow /> {t('decisionChart.title')}
      </DialogTrigger>
      <DialogContent
        data-testid="decision-chart"
        className="flex h-[min(52rem,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none sm:max-w-4xl"
      >
        <div className="flex min-h-12 shrink-0 items-center gap-2 border-b pr-11 pl-4">
          <DialogTitle>{t('decisionChart.title')}</DialogTitle>
          <InfoTip
            label={t('infoTip.about', { name: t('decisionChart.title') })}
            text={t('decisionChart.about', { boxes: MAX_BOXES })}
          />
          <Tip content={t('decisionChart.pretendTip')}>
            <Badge variant="outline" className="text-muted-foreground">
              {t('decisionChart.pretend')}
            </Badge>
          </Tip>
          {history.length > 0 && (
            <Tip content={t('decisionChart.undo')}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label={t('decisionChart.undo')}
                onClick={undo}
              >
                <Undo2 />
              </Button>
            </Tip>
          )}
        </div>

        <div className="relative min-h-0 flex-1">
          <div className="h-full overflow-y-auto overscroll-contain bg-muted/30 px-2 py-5">
            <Chart
              chart={chart}
              full={countOf(chart) >= MAX_BOXES}
              selected={selected}
              editing={editing}
              onSelect={select}
              onChange={change}
              newId={() => `box-${nextId.current++}`}
            />
            <TryState state={draft} onState={setDraft} />
          </div>
        </div>

        <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t bg-muted/50 px-4 py-2.5">
          <DraftStatus state={draft} onRetry={() => setDraft('making')} />
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {approval === 'approved' ? (
              <>
                <p role="status" className="flex min-w-0 items-center gap-1.5 font-medium">
                  <CircleCheck
                    className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                    aria-hidden
                  />
                  {t('decisionChart.approved')}
                </p>
                <Button variant="outline" onClick={() => setApproval('open')}>
                  <Undo2 /> {t('decisionChart.undo')}
                </Button>
              </>
            ) : (
              <>
                <p role="status" className="min-w-0 text-xs text-muted-foreground empty:hidden">
                  {approval === 'again' && t('decisionChart.again')}
                </p>
                <InfoTip
                  label={t('infoTip.about', { name: t('decisionChart.approve') })}
                  text={t('decisionChart.approveAbout')}
                />
                <Button disabled={draft !== 'ready'} onClick={() => setApproval('approved')}>
                  {t('decisionChart.approve')}
                </Button>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The UI draft: what it is doing, and its link once there is one. */
function DraftStatus({ state, onRetry }: { state: DraftState; onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('decisionChart.uiDraft')} className="flex min-h-8 min-w-0 items-center gap-2">
      {state === 'making' ? (
        <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : state === 'ready' ? (
        <MonitorSmartphone className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
      ) : (
        <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
      )}
      <p role="status" className="min-w-0 font-medium">
        {t(`decisionChart.draft.${state}`)}
        {state === 'failed' && (
          <span className="block text-xs font-normal text-muted-foreground">
            {t('decisionChart.draft.why')}
          </span>
        )}
      </p>
      {state === 'making' && (
        <InfoTip
          label={t('infoTip.about', { name: t('decisionChart.uiDraft') })}
          text={t('decisionChart.draft.makingAbout')}
        />
      )}
      {state === 'ready' && (
        // The draft of this very ticket is the page it is on.
        <a
          href={window.location.href}
          target="_blank"
          rel="noreferrer"
          className={buttonVariants({ variant: 'outline' })}
        >
          <ExternalLink /> {t('decisionChart.draft.open')}
        </a>
      )}
      {state === 'failed' && (
        <Button variant="outline" onClick={onRetry}>
          <RotateCcw /> {t('decisionChart.draft.retry')}
        </Button>
      )}
    </section>
  )
}

/**
 * Only in this draft: the real window has one state at a time and no such row. In the corner beside the chart, or below
 * it where there is no room beside.
 */
function TryState({ state, onState }: { state: DraftState; onState: (state: DraftState) => void }) {
  const { t } = useTranslation()
  return (
    <div className="mx-auto mt-6 flex w-fit flex-wrap items-center gap-1 rounded-lg border border-dashed px-2 py-1 text-xs text-muted-foreground lg:absolute lg:bottom-3 lg:left-3 lg:mt-0 lg:flex-col lg:items-start">
      <span>{t('decisionChart.draft.show')}</span>
      {(['making', 'ready', 'failed'] as const).map((s) => (
        <Button
          key={s}
          size="xs"
          variant={s === state ? 'secondary' : 'ghost'}
          aria-pressed={s === state}
          onClick={() => onState(s)}
        >
          {t(`decisionChart.draft.pick.${s}`)}
        </Button>
      ))}
    </div>
  )
}

/** The line a No takes back up to its question, right of both boxes. */
const BACK = 'pointer-events-none absolute right-2 w-4 border-muted-foreground/70'

function Chart({
  chart,
  full,
  selected,
  editing,
  onSelect,
  onChange,
  newId,
}: {
  chart: ChartBox[]
  full: boolean
  selected: string | null
  editing: boolean
  onSelect: (id: string | null, edit?: boolean) => void
  onChange: (next: ChartBox[]) => void
  newId: () => string
}) {
  const { t } = useTranslation()
  const root = useRef<HTMLOListElement>(null)
  useFlip(root, chart.map((b) => b.id).join())

  // A moved box is put back in the page, which drops its focus: the arrow that moved it keeps it.
  const moved = useRef<string | null>(null)
  useEffect(() => {
    if (!moved.current) return
    const button = root.current?.querySelector<HTMLElement>(`[data-tool="${moved.current}"]:not(:disabled)`)
    ;(button ?? root.current?.querySelector<HTMLElement>('[data-tool]:not(:disabled)'))?.focus()
    moved.current = null
  }, [chart])

  const shared = (box: ChartBox) => ({
    box,
    selected: selected === box.id,
    editing: editing && selected === box.id,
    onSelect,
    onRename: (title: string) => onChange(patchBox(chart, box.id, { title, mark: undefined })),
  })
  const remove = (id: string) => {
    onSelect(null)
    onChange(without(chart, id))
  }

  return (
    <ol ref={root} aria-label={t('decisionChart.title')} className="mx-auto flex w-full max-w-2xl flex-col">
      {chart.map((box, i) => {
        const next = chart[i + 1]
        const canMove = (by: number) => i + by >= 0 && i + by < chart.length && fits(swapped(chart, i, by))
        const move = (by: number, tool: string) => {
          moved.current = tool
          onChange(swapped(chart, i, by))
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
                      onClick={() => {
                        const id = newId()
                        const added = { id, title: t('decisionChart.newBox') }
                        onChange([...chart.slice(0, i + 1), added, ...chart.slice(i + 1)])
                        onSelect(id, true)
                      }}
                    >
                      <Plus />
                    </Tool>
                    {i > 0 && next && !chart.some((b) => b.no) && (
                      <Tool
                        name="split"
                        label={t('decisionChart.split')}
                        disabled={full}
                        onClick={() =>
                          onChange(
                            patchBox(chart, box.id, {
                              no: { id: newId(), title: t('decisionChart.newBox') },
                            }),
                          )
                        }
                      >
                        <Split className="rotate-180" />
                      </Tool>
                    )}
                    <Tool
                      name="remove"
                      label={t('decisionChart.remove')}
                      disabled={!fits(without(chart, box.id))}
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

/** One box: its title. A click selects it and opens the title for a new name, with what else can be done to it below. */
function Box({
  box,
  look,
  selected,
  editing,
  onSelect,
  onRename,
  tools,
}: {
  box: ChartBox
  look: keyof typeof LOOK
  selected: boolean
  editing: boolean
  onSelect: (id: string | null, edit?: boolean) => void
  onRename: (title: string) => void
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
  const plain = look === 'end' && selected
  return (
    <div
      data-box={box.id}
      className={cn(
        'relative border bg-card text-center text-sm font-medium shadow-xs transition-colors',
        LOOK[look],
        plain && 'bg-card text-foreground',
        selected && 'border-solid border-ring ring-3 ring-ring/50',
      )}
    >
      {box.mark && (
        <Badge className="absolute -top-2.5 right-3 z-[2] bg-amber-500 text-black">
          {t(`decisionChart.mark.${box.mark}`)}
        </Badge>
      )}
      {editing ? (
        <TitleField
          title={box.title}
          onDone={(title, how) => {
            if (title && title !== box.title) onRename(title)
            back.current = how !== 'blur'
            if (how === 'escape') onSelect(null)
            else onSelect(box.id)
          }}
        />
      ) : (
        <button
          ref={button}
          type="button"
          aria-pressed={selected}
          onClick={() => onSelect(box.id, true)}
          className="flex min-h-11 w-full items-center justify-center gap-2 rounded-[inherit] px-4 py-2 leading-snug outline-none hover:bg-accent/40 focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {Icon && <Icon className="size-4 shrink-0" aria-hidden />}
          {(look === 'start' || look === 'end') && (
            <span className="sr-only">{t(`decisionChart.${look}`)}</span>
          )}
          <span className="min-w-0 wrap-anywhere">{box.title}</span>
        </button>
      )}
      {selected && <div className="motion-fade flex justify-center gap-1 px-1 pb-1.5">{tools}</div>}
    </div>
  )
}

function TitleField({
  title,
  onDone,
}: {
  title: string
  onDone: (title: string, how: 'enter' | 'escape' | 'blur') => void
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(title)
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  useEffect(() => {
    field.current?.focus()
    field.current?.select()
  }, [])
  const finish = (how: 'enter' | 'escape' | 'blur') => {
    if (done.current) return
    done.current = true
    onDone(how === 'escape' ? title : text.trim(), how)
  }
  return (
    <textarea
      ref={field}
      rows={1}
      maxLength={MAX_TITLE}
      aria-label={t('decisionChart.name')}
      value={text}
      onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
      onBlur={() => finish('blur')}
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
      className="block field-sizing-content min-h-11 w-full resize-none bg-transparent px-4 py-3 text-center leading-snug outline-none focus-visible:ring-0 max-sm:text-base"
    />
  )
}

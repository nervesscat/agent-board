import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Info, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from 'cn'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import {
  AddStepSelect,
  DeleteWorkflowButton,
  NewWorkflowDialog,
  RenameWorkflowDialog,
  copyChoices,
} from '#/components/WorkflowCustom'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
import { ComplexityPicker, PresetSwitcher } from '#/components/WorkflowPresets'
import { TagMap } from '#/components/WorkflowTags'
import { WhatAgentsRead, readsKey } from '#/components/WorkflowReads'
import { WorkflowGraph, stepId } from '#/components/WorkflowGraph'
import { IdlePanel, SheetPanel, SidePanel, type WorkflowEdits } from '#/components/WorkflowPanel'
import type { RoundsFlight } from '#/components/WorkflowReview'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { del, errorMessage, get, patch, post, put, type WorkflowOverview } from '#/lib/api'
import { composing } from '#/lib/composing'
import type { Complexity } from '#/lib/constants'
import { hasGitSide, principalOf } from '#/lib/kinds'
import { levelDefFor } from '#/lib/workflowKinds'
import { useProject } from '#/lib/project'
import { revealElement } from '#/lib/reveal'
import {
  addStep,
  addableSteps,
  customSource,
  isWorkflowPreset,
  moveStep,
  presetSourceWith,
  removeStep,
  resolveWorkflow,
  type PresetTweak,
  type WorkflowPresetId,
  type WorkflowRef,
} from '#/lib/workflow'
import {
  tweakBody,
  withEffort,
  withEnabled,
  withAgent,
  withOrder,
  withRounds,
  withoutStep,
} from '#/lib/workflowEdit'
import { findNode } from '#/lib/workflowGraph'
import { roundsText } from '#/lib/workflowView'

/** The project's workflow: the overview of every preset, read once and kept as each change answers with the new one. */
const overviewKey = (projectId: string) => ['workflow', projectId] as const

type Entry = WorkflowOverview['presets'][number]

/**
 * What the model resolves an entry of the overview from: a custom workflow's source, or a preset's with the steps the
 * project's default carries (a mixed project's principal kind has its other kinds' steps too), as the server saves it.
 */
const refOf = (
  entry: Entry,
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): WorkflowRef =>
  entry.custom
    ? customSource(
        {
          id: entry.id,
          name: entry.label,
          base: entry.custom.base,
          seed: { order: entry.defaultOrder },
          mergeCheck: entry.custom.mergeCheck,
        },
        principalOf(kinds, principal),
        hasGitSide(kinds),
      )
    : presetSourceWith(levelDefFor(kinds, principal, entry.id as WorkflowPresetId), entry.defaultOrder)

/** Whether the page is wide enough for the settings to sit beside the graph (else they open as a sheet over it). */
const WIDE = '(min-width: 1024px)'
function useWide(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(WIDE)
      query.addEventListener('change', notify)
      return () => query.removeEventListener('change', notify)
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  )
}

/**
 * The Workflow page: the presets, and the one shown as a vertical graph of the steps a ticket's agent runs.
 * A node opens its settings beside the graph (a sheet on a phone): the Team agent of each node, and of a step
 * its effort, switch and place in the order, of the review its round counts. The complexity picked decides what
 * the graph shows (a low ticket skips steps and gets no review). Every change saves at once, one after another,
 * each built on what the last one saved.
 */
export function WorkflowPage({
  projectId,
  preset: pickedPreset,
  complexity,
  onView,
  onComplexity,
}: {
  projectId: string
  /** The preset shown; the project's active one when none is picked. */
  preset: string | undefined
  complexity: Complexity
  onView: (preset: string) => void
  onComplexity: (level: Complexity) => void
}) {
  const { t: tr } = useTranslation()
  const qc = useQueryClient()
  const key = overviewKey(projectId)
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => get<WorkflowOverview>(`/api/projects/${projectId}/workflow`),
  })
  const { data: project } = useProject(projectId)
  // Saves wait for each other: the next is built from what the one before it saved, never from older data.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  // The answer is the reason a save failed, or null once it was kept: an editor stays open on a refusal.
  const run = (
    job: () => Promise<WorkflowOverview & { created?: string }>,
    message = tr('common.saved'),
    after?: (overview: WorkflowOverview & { created?: string }) => void,
  ) => {
    const next = queue.current.then(job).then(
      (overview): string | null => {
        qc.setQueryData(key, overview)
        qc.invalidateQueries({ queryKey: readsKey(projectId) })
        qc.invalidateQueries({ queryKey: ['project', projectId] })
        toast.success(message)
        after?.(overview)
        return null
      },
      (err): string | null => {
        toast.error(errorMessage(err))
        qc.invalidateQueries({ queryKey: key })
        return errorMessage(err)
      },
    )
    queue.current = next
    return next
  }
  const [confirmingReset, setConfirmingReset] = useState(false)
  // The node whose settings are open, and a count that moves the focus into them when the keyboard chose it: 0 for
  // a node chosen with the mouse, so only the selection that asked for the focus gets it.
  const [selected, setSelected] = useState<string | null>(null)
  const [focusToken, setFocusToken] = useState(0)
  const wide = useWide()
  // The rounds being saved, per preset and level: the fields are made again when the node or the preset changes,
  // and the count sent but not yet answered must outlive them.
  const flights = useRef(new Map<string, RoundsFlight>())

  const active = data?.active
  // A workflow named in the link that the project does not have (deleted, or never there) shows the project's own.
  const missing =
    pickedPreset !== undefined && data !== undefined && !data.presets.some((p) => p.id === pickedPreset)
  const viewed = missing ? active : (pickedPreset ?? active)
  const current = data?.presets.find((p) => p.id === viewed)
  // The graph is the workflow and its saved tweaks resolved for the complexity: the board's own function.
  const workflow = useMemo(
    () =>
      current
        ? resolveWorkflow(
            refOf(current, project?.kinds, project?.principalKind),
            current.tweaks,
            complexity,
            data?.team,
            data?.holders,
          )
        : null,
    [current, complexity, data?.team, data?.holders, project?.kinds, project?.principalKind],
  )
  const node = workflow ? findNode(workflow, selected) : null
  // A node another preset does not have is not selected any more.
  const gone = selected !== null && workflow !== null && node === null
  useEffect(() => {
    if (gone) setSelected(null)
  }, [gone])
  if (error && !data)
    return (
      <div className="max-w-6xl space-y-6">
        <h1 className={cn(PAGE_TITLE, 'mb-4')}>{tr('workflowPage.title')}</h1>
        <LoadFailed error={error} />
      </div>
    )
  if (!data || !current || !workflow || !viewed) return <WorkflowSkeleton />

  /** The preset's tweak as it is saved now, changed by `build`, saved in place of it. */
  const edit = (build: (tweak: PresetTweak | null) => PresetTweak) =>
    run(async () => {
      // Read again just before the save: a change another client made since this page read the workflow is kept.
      const now = await get<WorkflowOverview>(`/api/projects/${projectId}/workflow`)
      const latest = now.presets.find((p) => p.id === viewed)
      return put<WorkflowOverview>(
        `/api/projects/${projectId}/workflow/${viewed}`,
        tweakBody(build(latest?.tweaks ?? null)),
      )
    })
  // The steps the workflow has with `t` saved on it, in order.
  const stepsOf = (t: PresetTweak | null) =>
    resolveWorkflow(refOf(current, project?.kinds, project?.principalKind), t, null).order
  const edits: WorkflowEdits = {
    setEnabled: (id, enabled) => edit((t) => withEnabled(t, id, enabled)),
    setEffort: (id, effort) => edit((t) => withEffort(t, id, effort)),
    setAgent: (nodeId, agent) => edit((t) => withAgent(t, nodeId, agent)),
    setRounds: (level, rounds) => edit((t) => withRounds(t, level, rounds)),
    move: (id, direction) =>
      edit((t) => {
        const moved = moveStep(
          refOf(current, project?.kinds, project?.principalKind),
          stepsOf(t),
          id,
          direction,
        )
        if (!moved.ok) throw new Error(moved.reason)
        return withOrder(t, moved.order)
      }),
    // Only a custom workflow has steps to take out.
    remove: current.custom
      ? (id) =>
          edit((t) => {
            const next = removeStep(stepsOf(t), id)
            if (!next.ok) throw new Error(next.reason)
            return withoutStep(t, id, next.order)
          })
      : undefined,
  }
  // A kind of step the custom workflow lacks put in, where the order allows it: that may be far down the graph, so
  // the page goes to it, marked, with the focus on it (Enter opens its settings).
  const addKind = async (id: string) => {
    const refused = await edit((t) => {
      const next = addStep(stepsOf(t), id, refOf(current, project?.kinds, project?.principalKind))
      if (!next.ok) throw new Error(next.reason)
      return withOrder(t, next.order)
    })
    if (refused === null) revealElement(stepId(id), qc, (el) => el.focus({ preventScroll: true }))
  }
  const create = async (name: string, from: string) => {
    return run(
      () =>
        post<WorkflowOverview & { created: string }>(`/api/projects/${projectId}/workflow/custom`, {
          name,
          from,
        }),
      tr('workflowPage.created'),
      (overview) => overview.created && onView(overview.created),
    )
  }
  const rename = (name: string) =>
    run(
      () => patch<WorkflowOverview>(`/api/projects/${projectId}/workflow/custom/${viewed}`, { name }),
      tr('workflowPage.renamed'),
    )
  const removeWorkflow = () =>
    run(
      () => del<WorkflowOverview>(`/api/projects/${projectId}/workflow/custom/${viewed}`),
      tr('workflowPage.deleted'),
      (overview) => onView(overview.active),
    )
  const makeActive = () =>
    run(
      () => put<WorkflowOverview>(`/api/projects/${projectId}/workflow`, { preset: viewed }),
      tr('common.saved'),
    )
  // The workflow the project follows now (its principal kind's, when the stored one is not offered), by its name.
  const activeName = isWorkflowPreset(data.active)
    ? tr(`workflowPresets.${data.active}.label`)
    : (data.presets.find((p) => p.id === data.active)?.label ?? data.active)
  // Keeping it saves the workflow the project follows now, which the project's kinds offer.
  const keepActive = () =>
    run(
      () => put<WorkflowOverview>(`/api/projects/${projectId}/workflow`, { preset: data.active }),
      tr('common.saved'),
    )
  const reset = () =>
    run(
      () => del<WorkflowOverview>(`/api/projects/${projectId}/workflow/${viewed}`),
      tr('workflowPage.reset'),
    )
  const isActive = viewed === active
  const presetLabel =
    current.custom || !isWorkflowPreset(current.id)
      ? current.label
      : tr(`workflowPresets.${current.id}.label`)
  const rounds = workflow.rounds[complexity]
  const flightOf = (level: Complexity) => {
    const flightKey = `${workflow.preset}:${level}`
    let flight = flights.current.get(flightKey)
    if (!flight) flights.current.set(flightKey, (flight = { sent: null, pending: 0 }))
    return flight
  }
  const select = (id: string, byKeyboard: boolean) => {
    setSelected(id)
    setFocusToken((t) => (byKeyboard ? t + 1 : 0))
  }
  const close = () => {
    const id = selected
    // Closed from inside the panel, the focus goes back to the node; a sheet does that itself.
    const inside = wide && document.activeElement?.closest('[data-panel="side"]') != null
    setSelected(null)
    if (inside)
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-step="${id}"]`)?.focus())
  }
  // A workflow the project does not offer shows no editors: only its rename and delete are there.
  const panel = node &&
    current.offered && {
      workflow,
      team: data.team,
      node,
      edits,
      flightOf,
      onClose: close,
    }

  return (
    <div className="max-w-6xl space-y-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <h1 className={PAGE_TITLE}>{tr('workflowPage.title')}</h1>
          <InfoTip
            label={tr('infoTip.about', { name: tr('workflowPage.title') })}
            text={tr('workflowPage.intro')}
          />
        </div>
        <NewWorkflowDialog choices={copyChoices(data.presets)} from={viewed} onCreate={create} />
      </div>

      {(data.fellBack || missing) && (
        <p
          data-workflow-notice
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="flex-1">
            {data.fellBack
              ? tr(data.followedDeleted ? 'workflowPage.fellBack' : 'workflowPage.fellBackNotOffered', {
                  standard: activeName,
                })
              : tr('workflowPage.notOwn')}
          </span>
          {data.fellBack && (
            <Button type="button" size="sm" variant="outline" data-keep-standard onClick={keepActive}>
              {tr('workflowPage.keepStandard', { label: activeName })}
            </Button>
          )}
        </p>
      )}

      <PresetSwitcher presets={data.presets} active={data.active} viewed={viewed} onView={onView} />

      <TagMap tags={data.tags} presets={data.presets} />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ComplexityPicker value={complexity} onChange={onComplexity} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {current.offered && !isActive && (
            <Button type="button" size="sm" onClick={makeActive}>
              <Check data-icon="inline-start" /> {tr('workflowPage.use')}
            </Button>
          )}
          {current.custom && <RenameWorkflowDialog name={current.label} onRename={rename} />}
          {current.custom && (
            <DeleteWorkflowButton
              name={current.label}
              followed={tr('workflowPresets.standard.label')}
              onDelete={removeWorkflow}
            />
          )}
          {current.offered && current.tweaked && (
            <AlertDialog open={confirmingReset} onOpenChange={setConfirmingReset}>
              <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
                <RotateCcw data-icon="inline-start" /> {tr('workflowPage.resetThis')}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle className="wrap-anywhere">
                    {tr('workflowPage.resetTitle', { label: presetLabel })}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="wrap-anywhere">
                    {tr('workflowPage.resetBody')}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{tr('common.cancel')}</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => {
                      setConfirmingReset(false)
                      reset()
                    }}
                  >
                    {tr('workflowPage.reset')}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          )}
        </div>
      </div>

      <section aria-label={tr('workflowPage.sectionLabel', { label: presetLabel })} className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <div className="flex min-w-0 items-center gap-1">
            <h2 className="min-w-0 text-base font-semibold wrap-anywhere">{presetLabel}</h2>
            {current.custom && (
              <InfoTip
                label={tr('infoTip.about', { name: presetLabel })}
                text={tr('workflowPage.customNote', {
                  base: tr(`workflowPresets.${current.custom.base}.label`),
                })}
              />
            )}
          </div>
          <p className="text-xs text-muted-foreground" data-summary>
            {workflow.order.includes('review')
              ? tr('workflowPage.summary', { count: workflow.numbered, rounds: roundsText(rounds) })
              : tr('workflowPage.summaryNoReview', { count: workflow.numbered })}
          </p>
          {current.custom && current.offered && (
            <div className="ml-auto w-full sm:w-auto">
              <AddStepSelect
                kinds={addableSteps(
                  workflow.order,
                  levelDefFor(project?.kinds, project?.principalKind, current.custom.base).steps,
                  hasGitSide(project?.kinds),
                )}
                onAdd={addKind}
              />
            </div>
          )}
        </div>
        {!current.offered && (
          <p className="text-xs text-muted-foreground" data-not-offered>
            {tr('workflowPage.notOffered')}
          </p>
        )}
        <div
          className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]"
          // Escape closes the settings, unless a list open on top of them is the one it is meant for. Decided
          // as the key goes down, before a control under the settings takes it.
          onKeyDownCapture={(e) => {
            // The read-only text under the graph is not the settings: Escape in it leaves them open.
            const inReads = e.target instanceof Element && e.target.closest('details') !== null
            if (e.key !== 'Escape' || composing(e)) return
            if (wide && selected !== null && !inReads && !listOpen()) close()
          }}
        >
          <div className="min-w-0 rounded-xl border bg-muted/20 bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:18px_18px] p-3 sm:p-4">
            <WorkflowGraph workflow={workflow} selected={node ? selected : null} onSelect={select} />
          </div>
          {/* Spans the graph's row and the read-only text's below it: a sticky element holds only within its grid
              area, so the area has to run to the page's end, or the panel is pushed up under the top bar there. */}
          {wide && current.offered && (
            <div className="sticky top-[calc(var(--top-bar)+1rem)] row-span-2 min-w-0">
              {panel ? <SidePanel {...panel} focusToken={focusToken} /> : <IdlePanel />}
            </div>
          )}
          {current.offered && (
            <div className="mt-2 min-w-0">
              <WhatAgentsRead projectId={projectId} preset={current.id} complexity={complexity} />
            </div>
          )}
        </div>
        {!wide && panel && <SheetPanel {...panel} />}
      </section>
    </div>
  )
}

function WorkflowSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="max-w-6xl space-y-6">
      {/* The page's name is there at once, as on every page, on a line as high as the loaded page's with its button. */}
      <div className="mb-4 flex min-h-8 items-center">
        <h1 className={PAGE_TITLE}>{t('workflowPage.title')}</h1>
      </div>
      <DelayedLoading label={t('loading.page')} className="space-y-6">
        <div aria-hidden className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-96" />
      </DelayedLoading>
    </div>
  )
}

/** Whether a list (a Select's options) is open on top of the page: its Escape closes it, not the settings. */
const listOpen = () => document.querySelector('[role="combobox"][aria-expanded="true"]') !== null

import { useMutation, useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { GitBranch, Layers, RefreshCw, Square } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { TFunction } from 'i18next'
import { z } from 'zod'

import { Empty } from '#/components/Empty'
import { Loading } from '#/components/Loading'
import {
  ManagedLine,
  PreviewActions,
  PreviewBadge,
  PreviewLimitEditor,
  previewActive,
} from '#/components/Preview'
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
import { Badge, CountBadge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Label } from '#/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, post, type ProjectPreview, type ProjectPreviews, type StopAll } from '#/lib/api'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { useHydrated } from '#/lib/useHydrated'
import { previewOpenLinks } from '#/lib/previewLinks'
import { useProject } from '#/lib/project'
import { recall, remember, whenArrived } from '#/lib/remembered'
import {
  ALL_STAGES,
  countByStage,
  inStageFilter,
  isStageFilter,
  resolveStageFilter,
  stageInSearch,
} from '#/lib/stageFilter'
import { type StageLike, stageBadge, stageOf } from '#/lib/stages'

// ?stage= is the stage whose previews show, `_all` for every stage (none, or a stage the project no
// longer has: the one this browser remembers for the project, else its first review stage, else, with none
// of its previews there, every stage). The router
// JSON-parses it, so a key such as `2026` or `true` arrives as a number or a boolean (`stageInSearch`).
export const Route = createFileRoute('/projects/$id/previews')({
  component: Previews,
  validateSearch: z.object({
    stage: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().catch(undefined),
  }),
})

// The last stage picked is remembered in this browser, per project, for a visit whose URL names none.
const stageKey = (projectId: string) => `previews.stage.${projectId}`

const GROUPS = [
  {
    key: 'running',
    title: 'previews.group.running',
    hint: 'previews.group.runningHint',
  },
  {
    key: 'stopped',
    title: 'previews.group.stopped',
    hint: 'previews.group.stoppedHint',
  },
] as const

function Previews() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const project = useProject(id)
  // Read after mount: the project may answer before React has hydrated this page, whose server had none.
  const hydrated = useHydrated()
  const stages = (hydrated && project.data?.stages) || []
  const inUrl = stageInSearch(stages, search.stage)
  // Polled only while the page is in view, faster while the board builds or starts one, as on a ticket.
  const { data, isLoading, isFetching, refetch, error } = useQuery({
    queryKey: ['previews', id],
    queryFn: () => get<ProjectPreviews>(`/api/projects/${id}/previews`),
    refetchInterval: (q) =>
      q.state.data?.previews.some((p) => previewActive(p.managed) && p.managed?.status !== 'running')
        ? 2_000
        : 15_000,
  })
  const previews = data?.previews ?? []
  // A refresh that is quick, or one that keeps the rows, shows no spinner.
  const spinning = useDelayedFlag(isFetching)

  // The stages come with the project, after mount (no loader), and storage is read only after mount
  // (src/lib/remembered.ts): the filter is known once the stages are and, unless the URL names one of
  // them, once the remembered stage is read. Until then a skeleton shows, on the server as in the
  // browser, rather than a list the filter would then change.
  const stagesKnown = hydrated && !project.isPending
  const storageKey = stageKey(id)
  const stageKeys = [ALL_STAGES, ...stages.map((s) => s.key)]
  const urlNamesStage = isStageFilter(stages, inUrl)
  // The stage remembered for the project read (undefined for none), null until read.
  const [remembered, setRemembered] = useState<{ key: string; value: string | undefined } | null>(null)
  // Read whenever the URL names no stage of the project: on every visit without one, the sidebar's link
  // included while the page stays mounted (a stage may have been picked since, in another tab too), for
  // another project, and once its stages have changed. The stage read goes in the URL, and a stage the
  // project does not have leaves it; the default stays out of it. The URL takes the value just read,
  // not the one this render holds, which can be older. Read once the move to the page has finished,
  // like any remembered choice (`whenArrived`).
  const router = useRouter()
  useEffect(() => {
    if (!stagesKnown || urlNamesStage) return
    return whenArrived(router, () => {
      const value = recall(storageKey, stageKeys)
      setRemembered({ key: storageKey, value })
      if (value !== inUrl) navigate({ search: (s) => ({ ...s, stage: value }), replace: true })
    })
  }, [storageKey, stagesKnown, urlNamesStage, inUrl, stageKeys.join()])
  const recalled = remembered?.key === storageKey ? remembered.value : null
  // None until the previews have loaded, rather than a 0 for every stage.
  const counts = data && countByStage(previews.map((p) => p.ticket.status))
  // The default goes by the previews as they first came: the filter does not change by itself under the reader.
  const [first, setFirst] = useState<{ project: string; counts: Map<string, number> } | null>(null)
  if (counts && first?.project !== id) setFirst({ project: id, counts })
  const firstCounts = first?.project === id ? first.counts : undefined
  const picked = urlNamesStage || isStageFilter(stages, recalled)
  const known =
    stagesKnown && (urlNamesStage || recalled !== null) && (picked || firstCounts !== undefined || !!error)
  const filter = resolveStageFilter(stages, inUrl, recalled, firstCounts)
  const pickStage = (key: string) => {
    navigate({ search: (s) => ({ ...s, stage: key }), replace: true })
    remember(storageKey, key)
    // So a visit without a stage in the URL (the sidebar's link) shows it from its first render.
    setRemembered({ key: storageKey, value: key })
  }

  const shown = previews.filter((p) => inStageFilter(filter, p.ticket.status))
  const filterName = filter === ALL_STAGES ? t('previews.allStages') : stageOf(stages, filter).name

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('settings.board.previews.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('previews.subtitle')}</p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
          {known ? (
            <StageFilter stages={stages} value={filter} counts={counts} onChange={pickStage} />
          ) : (
            <Skeleton className="h-7 w-48" />
          )}
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw data-icon="inline-start" className={spinning ? 'motion-safe:animate-spin' : ''} />{' '}
            {t('cleanup.refresh')}
          </Button>
        </div>
      </div>
      {data && (
        <PreviewsBar
          projectId={id}
          inUse={data.inUse}
          limit={data.limit}
          anyRunning={previews.some((p) => p.running)}
          onChange={() => void refetch()}
        />
      )}
      {error && <p className="text-sm text-destructive">{errorMessage(error)}</p>}
      {isLoading || !known ? (
        <PreviewsLoading />
      ) : !previews.length ? (
        !error && <Empty>{t('previews.empty')}</Empty>
      ) : !shown.length ? (
        <Empty>
          <p>{t('previews.noneIn', { name: filterName })}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => pickStage(ALL_STAGES)}>
            {t('previews.showAll')}
          </Button>
        </Empty>
      ) : (
        GROUPS.map((g) => {
          const items = shown.filter((p) => p.running === (g.key === 'running'))
          if (!items.length) return null
          return (
            <section key={g.key} aria-label={t(g.title)} className="space-y-1.5">
              <h2 className="text-sm font-medium">
                {t(g.title)} <span className="text-muted-foreground">· {items.length}</span>
              </h2>
              <p className="text-xs text-muted-foreground">{t(g.hint)}</p>
              <ul className="space-y-2">
                {items.map((p) => (
                  <PreviewItem
                    key={p.workspace.id}
                    p={p}
                    projectId={id}
                    stage={stages.length ? stageOf(stages, p.ticket.status) : null}
                    onChange={refetch}
                  />
                ))}
              </ul>
            </section>
          )
        })
      )}
    </div>
  )
}

/** Rows shaped like the previews' (a title line, the link, the branch), after a slow load only. */
function PreviewsLoading() {
  const { t } = useTranslation()
  const slow = useDelayedFlag(true)
  if (!slow) return null
  return (
    <Loading label={t('loading.previews')} className="space-y-1.5">
      <div aria-hidden className="space-y-1.5">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-4 w-2/3" />
        <ul className="space-y-2">
          {Array.from({ length: 3 }, (_, i) => (
            <li key={i} className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center gap-2">
                <Skeleton className="h-5 w-1/3" />
                <Skeleton className="h-4 w-16" />
                <Skeleton className="ml-auto h-5 w-20" />
              </div>
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-7 w-24" />
            </li>
          ))}
        </ul>
      </div>
    </Loading>
  )
}

/**
 * Picks the stage whose previews show, or every stage: the project's stages in board order, each with
 * how many previews it holds. A dropdown, as a project's stages do not fit a phone's width as tabs.
 */
function StageFilter({
  stages,
  value,
  counts,
  onChange,
}: {
  stages: StageLike[]
  value: string
  counts: Map<string, number> | undefined
  onChange: (key: string) => void
}) {
  const { t } = useTranslation()
  const options = [{ key: ALL_STAGES, name: t('previews.allStages') }, ...stages]
  // A list, not an object by key: a key such as `constructor` would be read from its prototype.
  const items = options.map((o) => ({ value: o.key, label: o.name }))
  // After a space, so the option reads "Done 2" to a screen reader; the flex layout drops the space.
  const count = (key: string) =>
    counts && (
      <>
        {' '}
        <CountBadge className="ml-auto">{counts.get(key) ?? 0}</CountBadge>
      </>
    )
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Label htmlFor="previews-stage">{t('previews.stage')}</Label>
      <Select value={value} onValueChange={(v) => v && onChange(v)} items={items}>
        <Tip content={t('previews.stageTip')}>
          <SelectTrigger id="previews-stage" size="sm" className="max-w-60 min-w-36">
            <SelectValue>
              {(v: string) => (
                <>
                  <span className="truncate">{options.find((o) => o.key === v)?.name ?? v}</span>
                  {count(v)}
                </>
              )}
            </SelectValue>
          </SelectTrigger>
        </Tip>
        {/* Below the trigger, from the top of the list: laid over it, near the top of the page, the
            list would open scrolled to the stage picked. */}
        <SelectContent alignItemWithTrigger={false} align="start">
          {options.map((o) => (
            <SelectItem key={o.key} value={o.key}>
              <span className="truncate">{o.name}</span>
              {count(o.key)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** "Stopped 2 · could not stop 1: …", for the toast after Stop all. */
function stopAllSummary({ stopped, skipped }: StopAll, t: TFunction) {
  if (!stopped.length && !skipped.length) return t('previews.nothingToStop')
  const could = skipped.length
    ? t('previews.couldNotStop', {
        count: skipped.length,
        list: skipped.map((s) => `#${s.ticketId} ${s.reason}`).join('; '),
      })
    : ''
  return [stopped.length || !could ? t('previews.stoppedCount', { count: stopped.length }) : '', could]
    .filter(Boolean)
    .join(' · ')
}

/**
 * The board-wide use of the preview limit (the previews the board builds or runs, every project's),
 * the limit itself, and Stop all for this project's previews, after a confirmation.
 */
function PreviewsBar({
  projectId,
  inUse,
  limit,
  anyRunning,
  onChange,
}: {
  projectId: string
  inUse: number
  limit: number
  anyRunning: boolean
  onChange: () => void
}) {
  const { t } = useTranslation()
  const [confirm, setConfirm] = useState(false)
  const stopAll = useMutation({
    mutationFn: () => post<StopAll>(`/api/projects/${projectId}/previews/stop`),
    onSuccess: (r) => {
      if (r.skipped.length) toast.warning(stopAllSummary(r, t))
      else toast.success(stopAllSummary(r, t))
      onChange()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border px-3 py-2 text-sm">
      <Tip content={t('previews.barTip')}>
        <span>
          <Trans
            i18nKey="previews.bar"
            values={{ inUse, limit }}
            components={{
              strong: <span className="font-medium" />,
              muted: <span className="text-muted-foreground" />,
            }}
          />
        </span>
      </Tip>
      <PreviewLimitEditor key={limit} id="previews-limit" limit={limit} />
      {anyRunning && (
        <AlertDialog open={confirm} onOpenChange={setConfirm}>
          <AlertDialogTrigger
            render={
              <Button variant="outline" size="sm" className="sm:ml-auto" disabled={stopAll.isPending} />
            }
          >
            <Square /> {t('previews.stopAllRuns')}
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('previews.stopAllTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('previews.stopAllDescription')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('previews.keepThem')}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  setConfirm(false)
                  stopAll.mutate()
                }}
              >
                {t('previews.stopAllRuns')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  )
}

function PreviewItem({
  p,
  projectId,
  stage,
  onChange,
}: {
  p: ProjectPreview
  projectId: string
  stage: StageLike | null
  onChange: () => Promise<unknown>
}) {
  const { t: tr } = useTranslation()
  const { workspace: w, ticket: t } = p
  // A link that answers, not a preview the board runs: whether the board may stop the server behind it.
  const link = !previewActive(p.managed) && !!p.check?.running
  // The board's own preview of the workspace: its link on this machine, or the proxied path on the tailnet.
  const links = p.managed?.proxyUrl ? previewOpenLinks(p.managed) : null
  return (
    <li className="min-w-0 space-y-1.5 rounded-lg border p-3 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          to="/projects/$id/features/$ticketId"
          params={{ id: projectId, ticketId: String(t.id) }}
          className="flex min-w-0 items-center gap-1 font-medium hover:underline"
        >
          {t.parentId && <Layers className="size-3 shrink-0 text-muted-foreground" />}
          <span className="shrink-0 text-muted-foreground">#{t.id}</span>
          <span className="truncate">{t.title}</span>
        </Link>
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium ${stage ? stageBadge(stage) : 'bg-muted'}`}
        >
          {stage?.name ?? t.status}
        </span>
        <PreviewBadge
          url={p.url}
          check={p.check}
          unchecked={tr('previews.uncheckedLink')}
          className="ml-auto"
        />
      </div>
      {p.url && (
        <Tip content={p.url}>
          <div className="truncate font-mono text-xs text-muted-foreground">{p.url}</div>
        </Tip>
      )}
      {p.managed && <ManagedLine m={p.managed} workspaceId={w.id} />}
      {links?.through && (
        <p className="text-xs">
          {tr('previews.throughBoard')}{' '}
          <a
            href={links.through}
            target="_blank"
            rel="noreferrer"
            className="font-mono break-all hover:underline"
            data-testid="preview-through-board"
          >
            {links.through}
          </a>
        </p>
      )}
      {links && !links.through && links.open && (
        <p className="text-xs">
          <a
            href={links.open}
            target="_blank"
            rel="noreferrer"
            className="font-mono break-all hover:underline"
            data-testid="preview-through-board"
          >
            {tr('previews.openThrough')}
          </a>
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <Tip
          content={
            w.path
              ? tr('runsCard.workspaceTip', { name: w.name, path: w.path })
              : tr('runsCard.workspaceTipNoPath', { name: w.name })
          }
        >
          <span className="inline-flex min-w-0 items-center gap-1 font-mono">
            <GitBranch className="size-3 shrink-0" /> <span className="truncate">{w.branch || w.name}</span>
          </span>
        </Tip>
        {w.agent && <Badge variant="secondary">{w.agent}</Badge>}
      </div>
      {link && p.linkStop && (
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {tr('previews.linkNotStopped', { reason: p.linkStop })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <PreviewActions
          workspaceId={w.id}
          url={p.url}
          managed={p.managed}
          cannotStart={p.cannotStart}
          linkStop={link ? p.linkStop : undefined}
          onChange={onChange}
          ticketId={t.id}
          ticketTitle={t.title}
          label={p.managed ? `${w.name} · ${p.managed.runName}` : w.name}
        />
      </div>
    </li>
  )
}

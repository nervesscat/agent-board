import { cn } from 'cn'
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import {
  ArrowDownAZ,
  ArrowDownNarrowWide,
  ArrowDownWideNarrow,
  ArrowDownZA,
  ClockArrowDown,
  ClockArrowUp,
  Loader2,
  type LucideIcon,
  Shapes,
  FunnelX,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import { ChipToggles } from '#/components/Chips'
import { DatePicker } from '#/components/DatePicker'
import { Empty, NothingFound } from '#/components/Empty'
import { FileGrid } from '#/components/FileGallery'
import { FilterCount } from '#/components/FilterCount'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
import { LeftOut, ScopeErrors } from '#/components/Scope'
import { Button } from '#/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Skeleton } from '#/components/ui/skeleton'
import { Switch } from '#/components/ui/switch'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, type Gallery } from '#/lib/api'
import { readThrough } from '#/lib/kept'
import {
  FILE_KINDS,
  fileKindLabel,
  type FileKind,
  GALLERY_SORTS,
  gallerySortLabel,
  type GallerySort,
  parseKinds,
} from '#/lib/fileKinds'
import { headOf } from '#/lib/combined'
import { useScopeView } from '#/lib/scopeView'
import { isDay } from '#/lib/reports'
import { forget, recallJson, rememberJson, useRestoreOnArrival } from '#/lib/remembered'
import { useDelayedFlag } from '#/lib/useDelayedFlag'

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isDay)

// The filters live in the URL, so a filtered gallery reloads and shares as it is: ?type=image,pdf (the
// kinds), ?from=&to= (local days, inclusive, on the upload date), ?sort= (an order of GALLERY_SORTS; none
// for newest first), ?archived=include. A value that is not one of these is dropped: the gallery shows
// unfiltered, or newest first, on that count.
export const Route = createFileRoute('/projects/$id/gallery')({
  component: GalleryPage,
  validateSearch: z.object({
    type: z.string().optional().catch(undefined),
    from: Day.optional().catch(undefined),
    to: Day.optional().catch(undefined),
    sort: z.enum(GALLERY_SORTS).optional().catch(undefined),
    archived: z.enum(['include']).optional().catch(undefined),
  }),
})

// What a project's gallery remembers of its filters (see GalleryPage): none left, nothing is kept.
const SAVED_GALLERY = z.object({
  type: z.string().optional(),
  sort: z.enum(GALLERY_SORTS).optional(),
  archived: z.literal('include').optional(),
})
function savedGallery(raw: unknown) {
  const saved = SAVED_GALLERY.safeParse(raw)
  if (!saved.success) return undefined
  const { type, sort, archived } = saved.data
  return type || sort || archived ? { type, sort, archived } : undefined
}
function keepGallery(key: string, filters: { type?: string; sort?: GallerySort; archived?: 'include' }) {
  const { type, sort, archived } = filters
  if (type || (sort && sort !== 'newest') || archived) rememberJson(key, { type, sort, archived })
  else forget(key)
}

const SORT_ICON: Record<GallerySort, LucideIcon> = {
  newest: ClockArrowDown,
  oldest: ClockArrowUp,
  name: ArrowDownAZ,
  'name-desc': ArrowDownZA,
  largest: ArrowDownWideNarrow,
  smallest: ArrowDownNarrowWide,
  type: Shapes,
}

function SortLabel({ sort }: { sort: GallerySort }) {
  const { t } = useTranslation()
  const Icon = SORT_ICON[sort]
  return (
    <>
      <Icon aria-hidden />
      {gallerySortLabel(sort, t)}
    </>
  )
}

function GalleryPage() {
  const { t } = useTranslation()
  const SORTS = GALLERY_SORTS.map((value) => ({ value, label: gallerySortLabel(value, t) }))
  const KIND_CHIPS = FILE_KINDS.map((key) => ({ key, label: fileKindLabel(key, t) }))
  const { id } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const kinds = parseKinds(search.type)
  const sort = search.sort ?? 'newest'
  // The kind, the order and the archived switch are kept per project; the dates are not (a day picked
  // goes stale, and hides new uploads). Reset clears them all, here too.
  const storedKey = `gallery.filters.${id}`
  const set = (patch: Partial<typeof search>) => {
    const next = { ...search, ...patch }
    navigate({ search: (s) => ({ ...s, ...patch }), replace: true })
    keepGallery(storedKey, next)
  }
  // A visit whose URL names none of them takes the ones this project last had.
  useRestoreOnArrival(id, !search.type && !search.sort && !search.archived, () => {
    const saved = recallJson(storedKey, savedGallery)
    if (saved)
      navigate({
        search: (s) => ({ ...s, type: saved.type, sort: saved.sort, archived: saved.archived }),
        replace: true,
      })
  })
  const toggleKind = (kind: FileKind, on: boolean) => {
    const next = FILE_KINDS.filter((k) => (k === kind ? on : kinds.includes(k)))
    set({ type: next.length ? next.join(',') : undefined })
  }

  const params = new URLSearchParams()
  if (kinds.length) params.set('type', kinds.join(','))
  if (search.from) params.set('from', search.from)
  if (search.to) params.set('to', search.to)
  if (sort !== 'newest') params.set('sort', sort)
  if (search.archived) params.set('archived', search.archived)
  const filters = params.toString()
  const filtered = Boolean(
    kinds.length || search.from || search.to || (search.sort && search.sort !== 'newest') || search.archived,
  )

  const reset = () =>
    set({ type: undefined, from: undefined, to: undefined, sort: undefined, archived: undefined })

  const { data, error, isPending, isPlaceholderData, hasNextPage, fetchNextPage, isFetchingNextPage } =
    useInfiniteQuery({
      queryKey: ['gallery', id, filters],
      queryFn: ({ pageParam, ...query }) => {
        const q = new URLSearchParams(params)
        if (pageParam) q.set('cursor', pageParam)
        return readThrough<Gallery>(`/api/projects/${id}/gallery?${q}`)({ pageParam, ...query })
      },
      initialPageParam: '',
      getNextPageParam: (last) => last.next ?? undefined,
      // A file an agent attaches meanwhile shows by itself, as on the other lists.
      refetchInterval: 30_000,
      // A filter keeps the tiles it replaces on show, dimmed; another project's never stay.
      placeholderData: (previous, previousQuery) =>
        previousQuery?.queryKey[1] === id ? keepPreviousData(previous) : undefined,
    })
  // Dimmed only when the answer takes a while: a quick one changes the tiles without a blink.
  const slow = useDelayedFlag(isPlaceholderData)
  const view = useScopeView(id)
  const head = headOf(data?.pages[0])
  const files = data?.pages.flatMap((p) => p.items) ?? []
  const nothing = !error && !isPending && !isPlaceholderData && !files.length

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1.5">
        <h1 className={PAGE_TITLE}>{t('gallery.page.title')}</h1>
        <LeftOut head={head} />
      </div>

      <div
        className="flex flex-wrap items-center gap-x-3 gap-y-3"
        role="group"
        aria-label={t('gallery.page.filters')}
      >
        <ChipToggles
          chips={KIND_CHIPS}
          value={kinds}
          onToggle={toggleKind}
          label={t('gallery.page.fileType')}
          // Five chips do not fit one row on a phone: there they wrap, and the page never scrolls sideways.
          className="edge-fade max-w-full flex-nowrap justify-start overflow-x-auto"
        />
        <div className="flex flex-wrap items-center gap-2">
          <DatePicker
            value={search.from}
            onChange={(day?: string) => set({ from: day })}
            placeholder={t('gallery.page.from')}
            max={search.to}
          />
          <DatePicker
            value={search.to}
            onChange={(day?: string) => set({ to: day })}
            placeholder={t('gallery.page.to')}
            min={search.from}
          />
        </div>
        <Select
          value={sort}
          onValueChange={(v) => set({ sort: v && v !== 'newest' ? (v as GallerySort) : undefined })}
          items={SORTS}
        >
          <Tip content={t('gallery.page.sortTip', { sort: gallerySortLabel(sort, t) })}>
            <SelectTrigger size="sm" aria-label={t('gallery.page.sort')} className="min-w-36">
              <SelectValue>{(v: GallerySort) => <SortLabel sort={v} />}</SelectValue>
            </SelectTrigger>
          </Tip>
          <SelectContent>
            {SORTS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                <SortLabel sort={o.value} />
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Tip content={t('gallery.page.archivedTip')}>
          <label className="inline-flex items-center gap-2 text-sm">
            <Switch
              size="sm"
              checked={search.archived === 'include'}
              onCheckedChange={(on) => set({ archived: on ? 'include' : undefined })}
            />
            {t('gallery.page.includeArchived')}
          </label>
        </Tip>
        {(kinds.length > 0 || search.from || search.to) &&
          // With the tiles it counts, also while those of the next filter are on their way: what stands after it stays.
          data?.pages[0]?.total != null && <FilterCount count={data.pages[0].total} of="files" />}
        {/* With nothing found, the box in place of the files offers it. */}
        {filtered && !nothing && (
          <Button variant="ghost" size="sm" onClick={reset}>
            <FunnelX data-icon="inline-start" /> {t('common.resetFilters')}
          </Button>
        )}
      </div>

      <ScopeErrors head={head} />
      {error ? (
        <LoadFailed error={error} text={t('gallery.page.loadError', { error: errorMessage(error) })} />
      ) : isPending || (isPlaceholderData && !files.length) ? (
        <DelayedLoading label={t('loading.files')}>
          <div aria-hidden className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {Array.from({ length: 10 }, (_, i) => (
              <div key={i} className="overflow-hidden rounded-lg border bg-card">
                <Skeleton className="aspect-[4/3] rounded-none" />
                <div className="space-y-1.5 p-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
            ))}
          </div>
        </DelayedLoading>
      ) : files.length ? (
        <div className="space-y-4" aria-busy={isPlaceholderData || undefined}>
          <div className={cn('transition-opacity', slow && 'opacity-60')}>
            <FileGrid files={files} nameOf={view.nameOf} />
          </div>
          {hasNextPage && !isPlaceholderData && (
            <MoreFiles
              loading={isFetchingNextPage}
              onNear={() => {
                if (hasNextPage && !isFetchingNextPage) void fetchNextPage()
              }}
            />
          )}
        </div>
      ) : filtered ? (
        <NothingFound action={t('common.resetFilters')} onAction={reset}>
          {t('gallery.page.noMatch')}
        </NothingFound>
      ) : (
        <Empty>{t('gallery.page.none')}</Empty>
      )}
    </div>
  )
}

/**
 * The end of the grid while more files are to come: the next page loads as it nears the screen, by a
 * scroll or by tabbing to the last tiles (focus scrolls them, and this, into view). Observed afresh
 * after each page, so a page too short to push it off the screen brings the one after it too.
 */
function MoreFiles({ loading, onNear }: { loading: boolean; onNear: () => void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDivElement>(null)
  const near = useRef(onNear)
  useEffect(() => {
    near.current = onNear
  })
  useEffect(() => {
    const el = ref.current
    if (!el || loading) return
    const io = new IntersectionObserver(([e]) => e?.isIntersecting && near.current(), {
      rootMargin: '0px 0px 600px 0px',
    })
    io.observe(el)
    return () => io.disconnect()
  }, [loading])
  return (
    <div ref={ref} data-slot="more-files" className="flex min-h-8 justify-center" role="status">
      {loading && (
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> {t('gallery.page.loadingMore')}
        </span>
      )}
    </div>
  )
}

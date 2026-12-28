import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Loader2, Square, Unplug, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { Tip } from '#/components/ui/tooltip'
import { handFocusToPage } from '#/components/UpdateCard'
import {
  errorMessage,
  get,
  type LeftoverProcess,
  type Leftovers as List,
  type LeftoverStop,
  post,
} from '#/lib/api'
import { ago, fileSize, formatNumber, stamp } from '#/lib/format'
import { useAnchor, useReveal } from '#/lib/reveal'

/** What the overload alert links to (alerts/machine.ts). */
const ANCHOR = 'leftovers'
const KEY = ['leftovers']

const keyOf = (p: { pid: number; start: string }) => `${p.pid}:${p.start}`

/** Stop's icon, filled: alone in a column, its outline reads as a checkbox. */
const StopIcon = () => <Square className="size-3.5 fill-current" />

/** Why a process was not stopped: the server's reason, or what the request failed with. */
type Refusal = { item: LeftoverProcess; reason: LeftoverStop['reason']; error?: string }

/**
 * What agents left running on the machine, whatever the project, each with Stop: drawn only while there is
 * something. `projectId` is the project whose page it is on: a ticket of another one names its project.
 */
export function Leftovers({ projectId }: { projectId?: number }) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => get<List>('/api/leftovers'),
    refetchInterval: 30_000,
  })
  const anchor = useAnchor()
  useReveal(anchor?.target === ANCHOR ? anchor : null, { ready: data !== undefined })
  // The question of Stop all, and what it counted when it was asked: that is what it stops.
  const [asking, setAsking] = useState(false)
  const [asked, setAsked] = useState<LeftoverProcess[]>([])
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  // A refused row stays with its reason, also once the list read again no longer has it, until it is dismissed.
  const [refused, setRefused] = useState<ReadonlyMap<string, Refusal>>(new Map())

  const items = data?.items ?? []
  const listed = new Set(items.map(keyOf))
  const rows = [
    ...items.map((item) => ({ item, over: false })),
    ...[...refused.values()]
      .filter((r) => !listed.has(keyOf(r.item)))
      .map(({ item }) => ({ item, over: true })),
  ].sort((a, b) => a.item.startedAt.localeCompare(b.item.startedAt))

  // None of what it asked about is listed any more: it closes, or it would open again over the next leftover.
  if (asking && !asked.some((item) => listed.has(keyOf(item)))) setAsking(false)

  // What leaves the card with the focus, a row or Stop all, hands it to the row that takes its place, or to the
  // page after the last, whatever took it away. Looked at while it is still drawn, and only for the card's own.
  const card = useRef<HTMLDivElement>(null)
  const question = useRef<HTMLDivElement>(null)
  const stopAll = useRef<HTMLButtonElement>(null)
  const keys = rows.map((r) => keyOf(r.item))
  const drawn = `${items.length > 1} ${keys.join()}`
  const last = useRef({ drawn, keys })
  /** The rows drawn before, from the focused one on; null when the focus was not in the card. */
  const leaving = useRef<string[] | null>(null)
  if (last.current.drawn !== drawn) {
    const active = document.activeElement
    const at = [...(card.current?.querySelectorAll('li') ?? [])].findIndex((li) => li.contains(active))
    if (card.current?.contains(active) || question.current?.contains(active))
      leaving.current = last.current.keys.slice(Math.max(at, 0))
    last.current = { drawn, keys }
  }
  /** The control of the row nearest to the first of `from` that is still there. */
  const nearest = (from: string[]) => {
    const all = [...(card.current?.querySelectorAll('li') ?? [])]
    const at = Math.max(from.map((key) => keys.indexOf(key)).find((i) => i >= 0) ?? all.length - 1, 0)
    for (const li of [...all.slice(at), ...all.slice(0, at).reverse()]) {
      const control = li.querySelector<HTMLElement>('button:not([disabled])') ?? li.querySelector('a')
      if (control) return control
    }
    return null
  }
  useLayoutEffect(() => {
    const from = leaving.current
    leaving.current = null
    const active = document.activeElement
    if (from === null || (active && active !== document.body)) return
    const next = nearest(from)
    if (next) next.focus({ preventScroll: true })
    else handFocusToPage()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when what is drawn changed
  }, [drawn])

  const stop = useMutation({
    mutationFn: (asked: LeftoverProcess[]) =>
      post<{ results: LeftoverStop[] }>('/api/leftovers/stop', {
        items: asked.map(({ pid, start }) => ({ pid, start })),
      }),
    onMutate: (asked) => {
      const keys = asked.map(keyOf)
      setPending((now) => new Set([...now, ...keys]))
      setRefused((now) => new Map([...now].filter(([key]) => !keys.includes(key))))
    },
    onSuccess: async ({ results }, asked) => {
      const stopped = new Set(results.filter((r) => r.stopped).map(keyOf))
      const byKey = new Map(asked.map((item) => [keyOf(item), item]))
      const not = results.filter((r) => !r.stopped)
      // A list asked for before the stop still has them: it is dropped, and read again.
      await client.cancelQueries({ queryKey: KEY })
      client.setQueryData<List>(
        KEY,
        (now) => now && { ...now, items: now.items.filter((i) => !stopped.has(keyOf(i))) },
      )
      if (not.length)
        setRefused((now) => {
          const next = new Map(now)
          for (const r of not) next.set(keyOf(r), { item: byKey.get(keyOf(r))!, reason: r.reason })
          return next
        })
      if (stopped.size) toast.success(t('leftovers.stopped', { count: stopped.size }))
    },
    onError: (err, asked) =>
      setRefused(
        (now) =>
          new Map([
            ...now,
            ...asked.map((item) => [keyOf(item), { item, reason: null, error: errorMessage(err) }] as const),
          ]),
      ),
    onSettled: (_, __, asked) => {
      const keys = new Set(asked.map(keyOf))
      setPending((now) => new Set([...now].filter((key) => !keys.has(key))))
      return client.invalidateQueries({ queryKey: KEY })
    },
  })

  if (!rows.length) return null
  const off = data?.stopOff != null
  const why = ({ reason, error }: Refusal) => {
    if (reason === 'ended' || reason === 'other-process') return t('leftovers.ended')
    if (reason === 'not-leftover') return t('leftovers.notLeftover')
    if (reason === 'not-allowed') return t('leftovers.notAllowed')
    if (reason === 'still-running') return t('leftovers.stillRunning')
    return t('leftovers.failed', { error })
  }
  return (
    <Card
      ref={card}
      id={ANCHOR}
      size="sm"
      role="region"
      aria-labelledby="leftovers-title"
      className="scroll-mt-16"
    >
      <CardHeader>
        <CardTitle className="flex min-h-7 flex-wrap items-center gap-2">
          <Unplug className="size-4 text-muted-foreground" aria-hidden />
          <span id="leftovers-title">{t('leftovers.title')}</span>
          {items.length > 0 && (
            <span className="rounded-full bg-muted px-1.5 text-xs font-normal text-muted-foreground tabular-nums">
              {items.length}
            </span>
          )}
          <InfoTip label={t('leftovers.about')} text={t('leftovers.aboutText')} />
        </CardTitle>
        {items.length > 1 && (
          <CardAction>
            <Tip content={t('leftovers.stopAll')}>
              <Button
                ref={stopAll}
                type="button"
                variant="outline"
                size="icon-sm"
                className="max-md:size-11"
                aria-label={t('leftovers.stopAll')}
                aria-haspopup="dialog"
                disabled={off}
                pending={pending.size > 0}
                onClick={() => {
                  setAsked(items)
                  setAsking(true)
                }}
              >
                <StopIcon />
              </Button>
            </Tip>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {off && <p className="text-xs text-muted-foreground">{t('leftovers.stopOff')}</p>}
        <ul className="-mr-2 max-h-80 divide-y overflow-x-hidden overflow-y-auto pr-2">
          {rows.map(({ item, over }) => {
            const key = keyOf(item)
            const refusal = refused.get(key)
            const busy = pending.has(key)
            const label = over ? t('leftovers.dismiss') : t('leftovers.stop', { command: item.command })
            return (
              <li key={key} className="flex min-w-0 items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <Tip content={<span className="block break-all">{item.folder}</span>}>
                    <span className="block w-fit max-w-full truncate font-mono text-xs">{item.command}</span>
                  </Tip>
                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                    {item.ticket ? (
                      <Tip content={item.ticket.title}>
                        <Link
                          to="/projects/$id/features/$ticketId"
                          params={{ id: String(item.ticket.projectId), ticketId: String(item.ticket.id) }}
                          className="max-w-full min-w-0 truncate text-foreground hover:underline"
                        >
                          <span className="text-muted-foreground">
                            {item.ticket.projectId !== projectId && `${item.ticket.project} `}#
                            {item.ticket.id}
                          </span>{' '}
                          {item.ticket.title}
                        </Link>
                      </Tip>
                    ) : (
                      <span className="text-foreground">{t('leftovers.folderDeleted')}</span>
                    )}
                    <Tip content={stamp(item.startedAt)}>
                      <span>{ago(item.startedAt)}</span>
                    </Tip>
                    <Tip content={t('leftovers.cpuTip')}>
                      <span className="tabular-nums">
                        {t('leftovers.cpu', {
                          percent: formatNumber(item.cpu / 100, {
                            style: 'percent',
                            maximumFractionDigits: 0,
                          }),
                        })}
                      </span>
                    </Tip>
                    <span className="tabular-nums">{fileSize(item.memory)}</span>
                    {item.processes > 1 && <span>{t('leftovers.processes', { count: item.processes })}</span>}
                  </div>
                  {refusal && (
                    <p role="alert" className="mt-1 text-xs break-words text-destructive">
                      {why(refusal)}
                    </p>
                  )}
                </div>
                <Tip content={label}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="max-md:size-11"
                    aria-label={label}
                    disabled={off && !over}
                    pending={busy}
                    onClick={() => {
                      if (!over) return stop.mutate([item])
                      setRefused((now) => new Map([...now].filter(([k]) => k !== key)))
                    }}
                  >
                    {over ? <X /> : busy ? <Loader2 className="animate-spin" /> : <StopIcon />}
                  </Button>
                </Tip>
              </li>
            )
          })}
        </ul>
      </CardContent>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        {/* Stop all goes with the second to last leftover: the focus then goes to a row. */}
        <AlertDialogContent ref={question} finalFocus={() => stopAll.current ?? nearest(keys) ?? true}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('leftovers.stopAllTitle', { count: asked.length })}</AlertDialogTitle>
            <AlertDialogDescription>{t('leftovers.stopAllText')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setAsking(false)
                stop.mutate(asked)
              }}
            >
              {t('leftovers.stopAllConfirm', { count: asked.length })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

import { useMutation } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ChevronDown } from 'lucide-react'

import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { errorMessage, put, type TicketFull } from '#/lib/api'
import { SEND_BACK_REASONS, type SendBackCheck, type SendBackReason } from '#/lib/constants'
import { stamp } from '#/lib/format'
import { useStages } from '#/lib/project'

const NONE = 'none'

/** Who made a move, and how; on the first row, which has no stage before it, who made the ticket. */
function whoMoved(e: TicketFull['stageHistory'][number], tr: TFunction): string {
  if (!e.by || !e.how) return e.from ? tr('stageHistory.how.unrecorded') : ''
  const how = e.how === 'board' && e.by !== 'board' ? 'boardFor' : e.how
  if (!e.from && how !== 'verdict') return tr(`stageHistory.made.${how}`, { by: e.by })
  return tr(`stageHistory.how.${how}`, { by: e.by })
}

/**
 * The ticket's stage history: each move between stages, oldest first, with who made it and how (the
 * human's move, the verdict, an agent, the board), the human's send-backs from review marked with their
 * reason (the human picks it here), and when its PR was merged. A ticket with nothing recorded says
 * that it has none. The header line (title, merged time, send-backs if any) always shows; the moves sit under
 * "Show more", folded, so a status change does not change the card's height.
 */
export function StageHistoryCard({ t, onChange }: { t: TicketFull; onChange: () => void }) {
  const { t: tr } = useTranslation()
  const stages = useStages(t.projectId)
  const [more, setMore] = useState(false)
  const stageName = (key: string) => stages.find((s) => s.key === key)?.name ?? key
  const sendBackOf = new Map(t.sendBacks.flatMap((b) => (b.eventId !== null ? [[b.eventId, b]] : [])))
  const setReason = useMutation({
    mutationFn: (v: { id: number; reason: SendBackReason | null }) =>
      put(`/api/tickets/${t.id}/send-backs/${v.id}`, { reason: v.reason }),
    onSuccess: onChange,
    onError: (e) => toast.error(errorMessage(e)),
  })
  const reasons = Object.fromEntries([
    [NONE, tr('stageHistory.reason.none')],
    ...SEND_BACK_REASONS.map((r) => [r, tr(`stageHistory.reason.${r}`)]),
  ])
  // A send-back whose stage event was not written still shows, after the moves.
  const unmatched = t.sendBacks.filter(
    (b) => b.eventId === null || !t.stageHistory.some((e) => e.id === b.eventId),
  )
  const reasonPicker = (b: TicketFull['sendBacks'][number]) => (
    <Select
      value={b.reason ?? NONE}
      items={reasons}
      onValueChange={(v) =>
        v && setReason.mutate({ id: b.id, reason: v === NONE ? null : (v as SendBackReason) })
      }
    >
      <SelectTrigger size="sm" aria-label={tr('stageHistory.reasonLabel')} disabled={setReason.isPending}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {[NONE, ...SEND_BACK_REASONS].map((r) => (
          <SelectItem key={r} value={r}>
            {reasons[r]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
  return (
    <section className="mt-4 rounded-lg border p-4" aria-label={tr('stageHistory.title')}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="shrink-0 text-sm font-medium">{tr('stageHistory.title')}</h2>
        {t.mergedAt && (
          <p
            className="min-w-0 basis-full break-words text-sm sm:flex-1 sm:basis-auto sm:truncate"
            data-testid="merged-at"
          >
            {tr('stageHistory.merged', { at: stamp(t.mergedAt) })}
          </p>
        )}
        {/* A count worth a word is one of something: none is what a ticket starts with. */}
        {t.sendBackCount > 0 && (
          <span className="shrink-0 text-xs text-muted-foreground" data-testid="send-back-count">
            {tr('stageHistory.sendBacks', { count: t.sendBackCount })}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto shrink-0"
          aria-expanded={more}
          aria-controls="stage-history-moves"
          onClick={() => setMore((v) => !v)}
        >
          {more ? tr('workTimeline.card.showLess') : tr('workTimeline.card.showMore')}
          <ChevronDown className={`size-3.5 transition-transform ${more ? 'rotate-180' : ''}`} aria-hidden />
        </Button>
      </div>
      {more && (
        <div id="stage-history-moves" className="mt-3">
          {t.stageHistory.length === 0 && unmatched.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr('stageHistory.empty')}</p>
          ) : (
            // Each row's time sits in a span of its own: the Activity feed's rows are the page's lists whose
            // items start with a <time>, and these are not rows of it.
            <ol className="space-y-1.5 text-xs" aria-label={tr('stageHistory.moves')}>
              {t.stageHistory.map((e) => {
                const back = sendBackOf.get(e.id)
                return (
                  <li key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                      <time dateTime={e.at}>{stamp(e.at)}</time>
                    </span>
                    <span className="min-w-0 break-words">
                      {e.from
                        ? tr('stageHistory.moved', { from: stageName(e.from), to: stageName(e.to) })
                        : tr('stageHistory.created', { to: stageName(e.to) })}
                    </span>
                    <span className="text-muted-foreground">{whoMoved(e, tr)}</span>
                    {back && (
                      <>
                        <Badge variant="outline">{tr('stageHistory.sentBack')}</Badge>
                        {reasonPicker(back)}
                        <SendBackDetails b={back} />
                      </>
                    )}
                  </li>
                )
              })}
              {unmatched.map((b) => (
                <li key={`b${b.id}`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                    <time dateTime={b.at}>{stamp(b.at)}</time>
                  </span>
                  <span className="min-w-0 break-words">
                    {tr('stageHistory.moved', { from: stageName(b.from), to: stageName(b.to) })}
                  </span>
                  <span className="text-muted-foreground">{tr('stageHistory.how.drag', { by: b.by })}</span>
                  <Badge variant="outline">{tr('stageHistory.sentBack')}</Badge>
                  {reasonPicker(b)}
                  <SendBackDetails b={b} />
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </section>
  )
}

/** A link when the reference is one, its text otherwise; a long word wraps rather than widening the page. */
function RefText({ reference }: { reference: string }) {
  if (/^https?:\/\//i.test(reference))
    return (
      <a
        href={reference}
        target="_blank"
        rel="noreferrer"
        className="break-all underline hover:text-foreground"
      >
        {reference}
      </a>
    )
  return <span className="break-all">{reference}</span>
}

/** One check as it was recorded: flagged with the finding's reference, not flagged, or not recorded. */
function CheckLine({
  kind,
  check,
  reference,
}: {
  kind: 'intent' | 'review'
  check: SendBackCheck | null
  reference: string
}) {
  const { t: tr } = useTranslation()
  const label = tr(`stageHistory.checks.${kind}`)
  return (
    <span>
      <span className="font-medium text-foreground">{label}:</span>{' '}
      {!check
        ? tr('stageHistory.checks.notRecorded')
        : check === 'flagged'
          ? tr('stageHistory.checks.flagged')
          : tr('stageHistory.checks.notFlagged')}
      {check === 'flagged' && reference && (
        <>
          {' · '}
          <RefText reference={reference} />
        </>
      )}
    </span>
  )
}

/**
 * What sits under a send-back: the human's words when an orchestrator relayed it from the chat, and for
 * a defect or misread send-back the two checks recorded next to it: whether the last intent check and
 * the last review round had flagged the point, with the finding's reference when they had.
 */
function SendBackDetails({ b }: { b: TicketFull['sendBacks'][number] }) {
  const { t: tr } = useTranslation()
  const checks = b.reason === 'defect' || b.reason === 'misread'
  if (!b.relayedBy && !checks) return null
  return (
    <div className="flex min-w-0 basis-full flex-col gap-1" data-testid={`send-back-checks-${b.id}`}>
      {b.relayedBy && (
        <p className="min-w-0 break-words text-muted-foreground">
          {tr('stageHistory.relayed', { by: b.relayedBy, text: b.relayedText })}
        </p>
      )}
      {checks && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <CheckLine kind="intent" check={b.intentCheck} reference={b.intentRef} />
          <CheckLine kind="review" check={b.reviewCheck} reference={b.reviewRef} />
        </div>
      )}
    </div>
  )
}

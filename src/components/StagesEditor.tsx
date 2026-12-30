import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { TitleTip } from '#/components/TitleTip'
import { TrashIcon } from '#/components/TrashIcon'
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
import { toastRefusal } from '#/components/Needs'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Tip } from '#/components/ui/tooltip'
import { del, errorMessage, get, patch, post, put } from '#/lib/api'
import { STAGE_COLORS, STAGE_KINDS, type StageColor, type StageKind } from '#/lib/constants'
import { useProject } from '#/lib/project'
import { STAGE_DOT } from '#/lib/stages'
import { ticketsKey } from '#/lib/tickets'
import { boardSentence } from '#/lib/kindWords'
import type { Kind } from '#/lib/kinds'
import type { Stage } from '#/db/schema'

type StageRow = Stage & { tickets: number }

/**
 * The project's stages, which are its board's columns: add, rename, recolour, change the kind,
 * reorder, delete. Every change saves at once.
 */
export function StagesEditor({ projectId, lead }: { projectId: string; lead: Kind }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const key = ['stages', projectId]
  const { data: stages } = useQuery({
    queryKey: key,
    queryFn: () => get<StageRow[]>(`/api/projects/${projectId}/stages`),
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['project', projectId] })
    qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
  }
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const add = useMutation({
    mutationFn: (v: { name: string; kind: StageKind }) => post(`/api/projects/${projectId}/stages`, v),
    onSuccess: refresh,
    onError,
  })
  const change = useMutation({
    mutationFn: (v: { id: number; name?: string; kind?: StageKind; color?: StageColor }) => {
      const { id, ...body } = v
      return patch(`/api/projects/${projectId}/stages/${id}`, body)
    },
    onSuccess: refresh,
    onError,
  })
  const reorder = useMutation({
    mutationFn: (ids: number[]) => put(`/api/projects/${projectId}/stages/order`, { ids }),
    onSuccess: refresh,
    onError,
  })
  const remove = useMutation({
    mutationFn: (v: { id: number; moveTo?: string; force?: boolean }) =>
      del(
        `/api/projects/${projectId}/stages/${v.id}${v.moveTo ? `?moveTo=${encodeURIComponent(v.moveTo)}` : ''}${v.force ? '&force=1' : ''}`,
      ),
    onSuccess: refresh,
    // Into a done stage, tickets whose needs are not merged yet hold it up; the human can move them anyway.
    onError: (err, v) =>
      toastRefusal(err, () => remove.mutate({ ...v, force: true }), t('stagesEditor.moveAnyway')),
  })

  const [name, setName] = useState('')
  const [kind, setKind] = useState<StageKind>('active')
  const kindItems = Object.fromEntries(STAGE_KINDS.map((k) => [k, t(`stagesEditor.kind.${k}`)]))

  if (!stages) return null
  const move = (i: number, dir: -1 | 1) => {
    const ids = stages.map((s) => s.id)
    ;[ids[i], ids[i + dir]] = [ids[i + dir]!, ids[i]!]
    reorder.mutate(ids)
  }
  return (
    <section id="stages" aria-label={t('stagesEditor.title')} className="max-w-3xl scroll-mt-16 space-y-3">
      <TitleTip
        heading={t('stagesEditor.title')}
        about={boardSentence(lead, t, 'stagesEditor.description', 'kindWords.stagesDescription')}
        className="text-xl font-semibold tracking-tight"
      />
      <ul className="divide-y rounded-md border">
        {stages.map((s, i) => (
          <li key={s.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <div className="flex">
              <Tip content={t('stagesEditor.moveEarlier', { name: s.name })}>
                <span className="inline-flex">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={i === 0 || reorder.isPending}
                    onClick={() => move(i, -1)}
                    aria-label={t('stagesEditor.moveEarlier', { name: s.name })}
                  >
                    <ArrowUp />
                  </Button>
                </span>
              </Tip>
              <Tip content={t('stagesEditor.moveLater', { name: s.name })}>
                <span className="inline-flex">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    disabled={i === stages.length - 1 || reorder.isPending}
                    onClick={() => move(i, 1)}
                    aria-label={t('stagesEditor.moveLater', { name: s.name })}
                  >
                    <ArrowDown />
                  </Button>
                </span>
              </Tip>
            </div>
            <ColorPick value={s.color} onChange={(color) => change.mutate({ id: s.id, color })} />
            <StageName
              value={s.name}
              stageKey={s.key}
              onSave={(name) => change.mutate({ id: s.id, name })}
              className="w-44"
            />
            <Select
              value={s.kind}
              onValueChange={(k) => k && change.mutate({ id: s.id, kind: k as StageKind })}
              items={kindItems}
            >
              <Tip content={t(`stagesEditor.hint.${s.kind}`)}>
                <SelectTrigger size="sm" className="min-w-32" aria-label={t('stagesEditor.kindName')}>
                  <SelectValue />
                </SelectTrigger>
              </Tip>
              <SelectContent>
                {STAGE_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`stagesEditor.kind.${k}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {/* How many tickets it holds is what its deletion asks about. */}
            <span className="ml-auto text-muted-foreground">
              <DeleteStage
                stage={s}
                others={stages.filter((o) => o.id !== s.id)}
                onDelete={(moveTo) => remove.mutate({ id: s.id, moveTo })}
              />
            </span>
          </li>
        ))}
      </ul>
      <WorkStage projectId={projectId} stages={stages} />
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!name.trim()) return
          add.mutate({ name: name.trim(), kind }, { onSuccess: () => setName('') })
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('stagesEditor.newPlaceholder')}
          maxLength={40}
          className="h-8 w-56"
        />
        <Select value={kind} onValueChange={(k) => k && setKind(k as StageKind)} items={kindItems}>
          <Tip content={t(`stagesEditor.hint.${kind}`)}>
            <SelectTrigger size="sm" className="min-w-32" aria-label={t('stagesEditor.kindName')}>
              <SelectValue />
            </SelectTrigger>
          </Tip>
          <SelectContent>
            {STAGE_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`stagesEditor.kind.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <InfoTip
          label={t('infoTip.about', { name: t(`stagesEditor.kind.${kind}`) })}
          text={t(`stagesEditor.hint.${kind}`)}
        />
        <Button type="submit" size="sm" disabled={!name.trim() || add.isPending}>
          <Plus data-icon="inline-start" /> {t('stagesEditor.add')}
        </Button>
      </form>
    </section>
  )
}

/** What the select shows for the project's default: the first active stage, whichever it is now. */
const FIRST_ACTIVE = '__first_active__'

/**
 * Where work starts: the active stage claiming a ticket (and a status given as in_progress or active)
 * puts it in. The first active stage until the human picks one; a pick whose stage is gone or no longer
 * active reads as the default again, as the server takes it.
 */
function WorkStage({ projectId, stages }: { projectId: string; stages: StageRow[] }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: project } = useProject(projectId)
  const save = useMutation({
    mutationFn: (workStage: string | null) =>
      patch<{ workStage: string | null }>(`/api/projects/${projectId}`, { workStage }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const active = stages.filter((s) => s.kind === 'active')
  if (!project) return null
  const first = active[0]
  const chosen = active.find((s) => s.key === project.workStage)
  const items = {
    [FIRST_ACTIVE]: first
      ? t('stagesEditor.firstActive', { name: first.name })
      : t('stagesEditor.firstActiveNone'),
    ...Object.fromEntries(active.map((s) => [s.key, s.name])),
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1.5">
        <span id="work-stage-label" className="text-sm font-medium">
          {t('stagesEditor.workStarts')}
        </span>
        <InfoTip
          label={t('infoTip.about', { name: t('stagesEditor.workStarts') })}
          text={t('stagesEditor.workStartsHint')}
        />
      </div>
      <Select
        value={chosen?.key ?? FIRST_ACTIVE}
        onValueChange={(v) => v && save.mutate(v === FIRST_ACTIVE ? null : v)}
        items={items}
        disabled={save.isPending}
      >
        <SelectTrigger size="sm" className="min-w-64" aria-labelledby="work-stage-label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(items).map(([key, label]) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** A name that saves when you leave the field or press Enter, and goes back on Escape. */
function StageName({
  value,
  stageKey,
  onSave,
  className = '',
}: {
  value: string
  /** What agents call the stage, whatever its name: in the field's tooltip. */
  stageKey: string
  onSave: (name: string) => void
  className?: string
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState(value)
  // Escape gives the edit up before the field blurs: the blur must not save what was typed.
  const cancelled = useRef(false)
  useEffect(() => setDraft(value), [value])
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false
      return
    }
    const name = draft.trim()
    if (!name) setDraft(value)
    else if (name !== value) onSave(name)
  }
  return (
    <Tip content={t('stagesEditor.keyTip', { key: stageKey })}>
      <Input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          // The keys of an IME composition are the input method's: its Enter confirms a word, it does not save the name.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            cancelled.current = true
            setDraft(value)
            e.currentTarget.blur()
          }
        }}
        maxLength={40}
        aria-label={t('stagesEditor.stageName')}
        className={`h-8 ${className}`}
      />
    </Tip>
  )
}

function ColorPick({ value, onChange }: { value: StageColor; onChange: (c: StageColor) => void }) {
  const { t } = useTranslation()
  const colorItems = Object.fromEntries(STAGE_COLORS.map((c) => [c, t(`stagesEditor.color.${c}`)]))
  return (
    <Select value={value} onValueChange={(c) => c && onChange(c as StageColor)} items={colorItems}>
      <SelectTrigger
        size="sm"
        aria-label={`${t('stagesEditor.colour')}: ${t(`stagesEditor.color.${value}`)}`}
      >
        {/* The dot is the colour: its name is in the list and in the control's own name. */}
        <SelectValue>
          {(c: StageColor) => (
            <span className={`block size-3 rounded-full forced-color-adjust-none ${STAGE_DOT[c]}`} />
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {STAGE_COLORS.map((c) => (
          <SelectItem key={c} value={c}>
            <span className="inline-flex items-center gap-1.5">
              <span className={`size-3 rounded-full forced-color-adjust-none ${STAGE_DOT[c]}`} />{' '}
              {t(`stagesEditor.color.${c}`)}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** Delete, asking where its tickets go when it has any. */
function DeleteStage({
  stage,
  others,
  onDelete,
}: {
  stage: StageRow
  others: StageRow[]
  onDelete: (moveTo?: string) => void
}) {
  const { t } = useTranslation()
  const [moveTo, setMoveTo] = useState<string>('')
  const items = Object.fromEntries(others.map((o) => [o.key, o.name]))
  return (
    <AlertDialog>
      <Tip content={t('stagesEditor.delete', { name: stage.name })}>
        <span className="inline-flex">
          <AlertDialogTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={!others.length}
                aria-label={t('stagesEditor.delete', { name: stage.name })}
              />
            }
          >
            <TrashIcon />
          </AlertDialogTrigger>
        </span>
      </Tip>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('stagesEditor.deleteTitle', { name: stage.name })}</AlertDialogTitle>
          <AlertDialogDescription>
            {stage.tickets ? t('stagesEditor.holds', { count: stage.tickets }) : t('stagesEditor.holdsNone')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {stage.tickets > 0 && (
          <Select value={moveTo || null} onValueChange={(v) => setMoveTo(v ?? '')} items={items}>
            <SelectTrigger size="sm" className="w-full" aria-label={t('stagesEditor.moveTo')}>
              <SelectValue placeholder={t('stagesEditor.moveTo')} />
            </SelectTrigger>
            <SelectContent>
              {others.map((o) => (
                <SelectItem key={o.key} value={o.key}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('stagesEditor.cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={stage.tickets > 0 && !moveTo}
            onClick={() => onDelete(stage.tickets ? moveTo : undefined)}
          >
            {t('stagesEditor.deleteConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

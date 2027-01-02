import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { LayoutEditor } from '#/components/LayoutEditor'
import { ListInput } from '#/components/ListInput'
import { SettingsLoading } from '#/components/Loading'
import { LoadFailed } from '#/components/LoadProblem'
import { NotificationSettings } from '#/components/NotificationSettings'
import { ResumeSettings } from '#/components/ResumeSettings'
import { RunsSettings } from '#/components/RunsSettings'
import { StagesEditor } from '#/components/StagesEditor'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { KindPicker } from '#/components/KindPicker'
import { ResetToDefault, toastSaved } from '#/components/ResetToDefault'
import { SaveState } from '#/components/SaveState'
import { SECTION_TITLE, TitleTip } from '#/components/TitleTip'
import { errorMessage, get, patch } from '#/lib/api'
import { STALL_MINUTES, WAITING_LONG_DAYS } from '#/lib/constants'
import { defaultTagSuggestionsFor, leadKindOf } from '#/lib/kindWords'
import { type Kind, principalOf } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import { useAnchor, useReveal } from '#/lib/reveal'
import { wasChangedMeanwhile } from '#/lib/sharedText'
import { DEFAULT_TAG_SUGGESTIONS, cleanSuggestions, joinSuggestions } from '#/lib/tags'
import { addTasks } from '#/lib/tasks'
import { useUnsaved } from '#/lib/unsaved'
import { useEdited } from '#/lib/useEdited'

/** One project's settings: the project tab of the Settings page. */
export function ProjectSettings({ id }: { id: string }) {
  const navigate = useNavigate()
  const { data: p, error } = useProject(id)
  const anchor = useAnchor()
  // A link into a section (#layout) lands on it on an in-app navigation too.
  useReveal(anchor, { page: id, ready: p !== undefined })
  // A page loaded afresh sends no fragment to the server, so `beforeLoad` cannot see this one: follow
  // an old #instructions-history link once the page runs.
  const oldHistory = anchor?.target === 'instructions-history'
  useEffect(() => {
    if (oldHistory)
      void navigate({
        to: '/projects/$id/instructions',
        params: { id },
        hash: 'instructions-history',
        replace: true,
      })
  }, [oldHistory, navigate, id])
  if (oldHistory) return null
  if (!p) return error ? <LoadFailed error={error} /> : <SettingsLoading />
  // The lead kind names the words the sections below use (the board, the tags a reset offers).
  const lead = leadKindOf(p.kinds, p.principalKind)
  return (
    <div className="space-y-8">
      <ProjectKinds key={`kinds-${id}`} projectId={id} saved={p.kinds} principal={p.principalKind} />
      <DefaultPhases key={id} projectId={id} saved={p.defaultPhases} />
      <TagSuggestions
        key={`tags-${id}`}
        projectId={id}
        saved={p.tagSuggestions}
        defaults={defaultTagSuggestionsFor(p.kinds, lead, DEFAULT_TAG_SUGGESTIONS)}
      />
      <StallMinutes key={`stall-${id}`} projectId={id} saved={p.stallMinutes} />
      <WaitingLong key={`waiting-${id}`} projectId={id} saved={p.waitingLongDays} />
      <NotificationSettings key={`notifications-${id}`} projectId={id} />
      <StagesEditor projectId={id} lead={lead} />
      <RunsSettings projectId={id} />
      <ResumeSettings key={`resume-${id}`} projectId={id} />
      <LayoutEditor key={`layout-${id}`} projectId={id} saved={p.layout} kinds={p.kinds} lead={lead} />
    </div>
  )
}

/**
 * What the project is for: its kinds. Software keeps the git side (repositories, PRs, CI, previews,
 * Cleanup); a project with none of software hides it. Changing a kind keeps its repos and PRs stored.
 */
function ProjectKinds({
  projectId,
  saved,
  principal,
}: {
  projectId: string
  saved: Kind[]
  principal: Kind
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [kinds, setKinds] = useEdited<Kind[]>(saved)
  const [lead, setLead] = useEdited<Kind>(principal)
  // The lead is one of the kinds: a kind taken away hands it on to the first kind left (the server does the same).
  const shownLead = principalOf(kinds, lead)
  const dirty = kinds.join(',') !== saved.join(',') || shownLead !== principal
  const save = useMutation({
    mutationFn: (next: { kinds: Kind[]; principalKind: Kind }) =>
      patch<{ kinds: Kind[]; principalKind: Kind }>(`/api/projects/${projectId}`, next),
    onSuccess: async (row) => {
      setKinds(row.kinds)
      setLead(row.principalKind)
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('kinds.legend'), dirty && !save.isPending)
  return (
    <section id="kinds" aria-label={t('kinds.legend')} className="max-w-3xl scroll-mt-16 space-y-3">
      <TitleTip
        heading={t('kinds.legend')}
        about={t('projectSettings.kinds.description')}
        className={SECTION_TITLE}
      />
      <KindPicker
        value={kinds}
        onChange={setKinds}
        principal={shownLead}
        onPrincipalChange={setLead}
        titled
      />
      <div className="flex items-center justify-end gap-2">
        <SaveState dirty={dirty} className="mr-auto" />
        <Button
          type="button"
          size="sm"
          disabled={!dirty || kinds.length === 0 || save.isPending}
          onClick={() => save.mutate({ kinds, principalKind: shownLead })}
        >
          {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
        </Button>
      </div>
    </section>
  )
}

/**
 * The top-level phases every new ticket of the project starts with, in order: the list in effect
 * (the built-in one until it is changed). Emptying it seeds nothing; the built-in list can be had back.
 * Agents read it in `get_project` and change the phases per ticket.
 */
function DefaultPhases({ projectId, saved }: { projectId: string; saved: string[] }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // The list in effect follows the project: a change of its kinds changes the built-in phases it has.
  const [items, setItems] = useEdited(saved)
  const [text, setText] = useState('')
  // What Save would store: the list with what is typed and not yet added.
  const phases = addTasks(items, text)
  const dirty = phases.join('\n') !== saved.join('\n')
  const save = useMutation({
    // `was`: the list a reset replaces, which its toast offers back.
    mutationFn: ({ defaultPhases }: { defaultPhases: string[] | null; was?: string[] }) =>
      patch<{ defaultPhases: string[] }>(`/api/projects/${projectId}`, { defaultPhases }),
    onSuccess: async (row, { was }) => {
      setItems(row.defaultPhases)
      setText('')
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      const replaced = was && was.join('\n') !== row.defaultPhases.join('\n')
      toastSaved(t, replaced ? () => save.mutate({ defaultPhases: was }) : undefined)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('projectSettings.phases.title'), dirty && !save.isPending)
  return (
    <section
      id="default-phases"
      aria-label={t('projectSettings.phases.title')}
      className="max-w-3xl scroll-mt-16 space-y-3"
    >
      <TitleTip
        heading={t('projectSettings.phases.title')}
        about={t('projectSettings.phases.description')}
        className={SECTION_TITLE}
      />
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !save.isPending) save.mutate({ defaultPhases: phases })
        }}
      >
        {items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('projectSettings.phases.empty')}</p>
        )}
        <Label htmlFor="default-phases-new" className="sr-only">
          {t('projectSettings.phases.new')}
        </Label>
        <ListInput
          id="default-phases-new"
          value={items}
          onChange={setItems}
          text={text}
          onTextChange={setText}
          label={t('projectSettings.phases.list')}
          placeholder={t('projectSettings.phases.placeholder')}
          addLabel={t('projectSettings.phases.add')}
          reorderable
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SaveState dirty={dirty} className="mr-auto" />
          <ResetToDefault
            disabled={save.isPending}
            onClick={() => save.mutate({ defaultPhases: null, was: saved })}
          />
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
          </Button>
        </div>
      </form>
    </section>
  )
}

/**
 * The tags offered as chips under every ticket's tags field, before the ones the
 * project's tickets carry. Emptying it offers none of its own; the defaults can be had back.
 */
function TagSuggestions({
  projectId,
  saved,
  defaults,
}: {
  projectId: string
  saved: string[]
  defaults: string[]
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // Agents change this list too (set_tag_suggestions): what they add or remove meanwhile stays, beside the edit.
  const [items, setItems] = useEdited(saved, undefined, joinSuggestions)
  const [text, setText] = useState('')
  // What Save would store: the list with what is typed and not yet added, trimmed, repeats left out.
  const tags = cleanSuggestions(addTasks(items, text))
  const dirty = tags.join('\n') !== saved.join('\n')
  const save = useMutation({
    // `was`: the list a reset replaces, which its toast offers back.
    mutationFn: async ({
      tagSuggestions,
      replace,
    }: {
      tagSuggestions: string[]
      was?: string[]
      replace?: boolean
    }) => {
      const send = (list: string[], tagSuggestionsWas?: string[]) =>
        patch<{ tagSuggestions: string[] }>(`/api/projects/${projectId}`, {
          tagSuggestions: list,
          tagSuggestionsWas,
        })
      // A reset, and its undo, replace the list whatever it holds.
      if (replace) return send(tagSuggestions)
      try {
        return await send(tagSuggestions, saved)
      } catch (err) {
        if (!wasChangedMeanwhile(err)) throw err
        const now = (await get<{ tagSuggestions: string[] }>(`/api/projects/${projectId}`)).tagSuggestions
        return send(joinSuggestions(saved, tagSuggestions, now), now)
      }
    },
    onSuccess: async (row, { was }) => {
      setItems(row.tagSuggestions)
      setText('')
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      const replaced = was && was.join('\n') !== row.tagSuggestions.join('\n')
      toastSaved(t, replaced ? () => save.mutate({ tagSuggestions: was, replace: true }) : undefined)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('projectSettings.tags.title'), dirty && !save.isPending)
  return (
    <section
      id="tag-suggestions"
      aria-label={t('projectSettings.tags.title')}
      className="max-w-3xl scroll-mt-16 space-y-3"
    >
      <TitleTip
        heading={t('projectSettings.tags.title')}
        about={t('projectSettings.tags.description')}
        className={SECTION_TITLE}
      />
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !save.isPending) save.mutate({ tagSuggestions: tags })
        }}
      >
        {items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('projectSettings.tags.empty')}</p>
        )}
        <Label htmlFor="tag-suggestions-new" className="sr-only">
          {t('projectSettings.tags.new')}
        </Label>
        <ListInput
          id="tag-suggestions-new"
          value={items}
          onChange={setItems}
          text={text}
          onTextChange={setText}
          label={t('projectSettings.tags.title')}
          placeholder={t('projectSettings.tags.placeholder')}
          addLabel={t('projectSettings.tags.add')}
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SaveState dirty={dirty} className="mr-auto" />
          <ResetToDefault
            disabled={save.isPending}
            onClick={() => save.mutate({ tagSuggestions: defaults, was: saved, replace: true })}
          />
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
          </Button>
        </div>
      </form>
    </section>
  )
}

/**
 * How many days a ticket may wait in a review stage, or in To do, before Needs you lists it as waiting long,
 * oldest first. Bug and Security tickets in To do are listed after a day whatever this is.
 */
function WaitingLong({ projectId, saved }: { projectId: string; saved: number }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [text, setText] = useEdited(String(saved))
  const days = Number(text)
  const valid = Number.isInteger(days) && days >= WAITING_LONG_DAYS.min && days <= WAITING_LONG_DAYS.max
  const dirty = valid && days !== saved
  const save = useMutation({
    mutationFn: (waitingLongDays: number) =>
      patch<{ waitingLongDays: number }>(`/api/projects/${projectId}`, { waitingLongDays }),
    onSuccess: async (row) => {
      setText(String(row.waitingLongDays))
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('projectSettings.waitingLong.title'), text !== String(saved) && !save.isPending)
  return (
    <section
      id="waiting-too-long"
      aria-label={t('projectSettings.waitingLong.title')}
      className="max-w-3xl scroll-mt-16 space-y-3"
    >
      <h2 className={SECTION_TITLE}>{t('projectSettings.waitingLong.title')}</h2>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !save.isPending) save.mutate(days)
        }}
      >
        <div className="flex items-center gap-1.5">
          <Label htmlFor="waiting-long-days">{t('projectSettings.waitingLong.label')}</Label>
          <InfoTip
            label={t('infoTip.about', { name: t('projectSettings.waitingLong.label') })}
            text={t('projectSettings.waitingLong.description')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="waiting-long-days"
            type="number"
            inputMode="numeric"
            min={WAITING_LONG_DAYS.min}
            max={WAITING_LONG_DAYS.max}
            step={1}
            className="w-32"
            value={text}
            aria-invalid={!valid}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
          </Button>
          <span
            className={`text-xs ${valid ? 'text-muted-foreground' : 'text-destructive'}`}
            aria-live="polite"
          >
            {valid
              ? dirty && t('projectSettings.unsaved')
              : t('projectSettings.stall.invalid', {
                  min: WAITING_LONG_DAYS.min,
                  max: WAITING_LONG_DAYS.max,
                })}
          </span>
        </div>
      </form>
    </section>
  )
}

/**
 * How long a ticket in an active stage may go without an event on its work timeline (a heartbeat, a
 * span, a wait, a push…) before it reads as stalled, on its card, on the Roadmap and in Needs you.
 */
function StallMinutes({ projectId, saved }: { projectId: string; saved: number }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [text, setText] = useEdited(String(saved))
  const minutes = Number(text)
  const valid = Number.isInteger(minutes) && minutes >= STALL_MINUTES.min && minutes <= STALL_MINUTES.max
  const dirty = valid && minutes !== saved
  const save = useMutation({
    mutationFn: (stallMinutes: number) =>
      patch<{ stallMinutes: number }>(`/api/projects/${projectId}`, { stallMinutes }),
    onSuccess: async (row) => {
      setText(String(row.stallMinutes))
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  useUnsaved(t('projectSettings.stall.title'), text !== String(saved) && !save.isPending)
  return (
    <section
      id="stalled-tickets"
      aria-label={t('projectSettings.stall.title')}
      className="max-w-3xl scroll-mt-16 space-y-3"
    >
      <h2 className={SECTION_TITLE}>{t('projectSettings.stall.title')}</h2>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !save.isPending) save.mutate(minutes)
        }}
      >
        <div className="flex items-center gap-1.5">
          <Label htmlFor="stall-minutes">{t('projectSettings.stall.label')}</Label>
          <InfoTip
            label={t('infoTip.about', { name: t('projectSettings.stall.label') })}
            text={t('projectSettings.stall.description')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id="stall-minutes"
            type="number"
            inputMode="numeric"
            min={STALL_MINUTES.min}
            max={STALL_MINUTES.max}
            step={1}
            className="w-32"
            value={text}
            aria-invalid={!valid}
            onChange={(e) => setText(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={!dirty || save.isPending}>
            {save.isPending ? t('projectSettings.saving') : t('projectSettings.save')}
          </Button>
          <span
            className={`text-xs ${valid ? 'text-muted-foreground' : 'text-destructive'}`}
            aria-live="polite"
          >
            {valid
              ? dirty && t('projectSettings.unsaved')
              : t('projectSettings.stall.invalid', { min: STALL_MINUTES.min, max: STALL_MINUTES.max })}
          </span>
        </div>
      </form>
    </section>
  )
}

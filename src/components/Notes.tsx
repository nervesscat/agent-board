import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Pin, PinOff, Plus, StickyNote } from 'lucide-react'
import { useContext, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { CardHeading } from '#/components/CardHeading'
import { ChangedMeanwhile } from '#/components/ChangedMeanwhile'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { PartFailed } from '#/components/LoadProblem'
import { Markdown } from '#/components/Markdown'
import { TrashIcon } from '#/components/TrashIcon'
import { TitleCount } from '#/components/ui/badge'
import { SubmitButton } from '#/components/SubmitButton'
import { Button } from '#/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Textarea } from '#/components/ui/textarea'
import { Tip } from '#/components/ui/tooltip'
import { cn } from '#/lib/utils'
import { errorMessage, get, patch, post, type ProjectNote, type ProjectSummary } from '#/lib/api'
import { type Listing, itemsOf } from '#/lib/combined'
import { useInlineForm } from '#/lib/inlineForm'
import { hasGitSide } from '#/lib/kinds'
import { usePending } from '#/lib/pending'
import { BlocksOf, useProjects } from '#/lib/project'
import { wasChangedMeanwhile } from '#/lib/sharedText'
import { submitKey } from '#/lib/submitKey'
import { undoableDelete } from '#/lib/undoable'

/**
 * The project's notes: the short facts the human and every agent must not rediscover (a command, a
 * path, a rule, a reminder). The card shows a few, pinned first, and edits them in place; the manage
 * dialog holds the whole list. Both read and write the project's notes route, so an agent's note shows
 * here and a note added here reaches `get_project`.
 */

const LABEL_MAX = 60
const BODY_MAX = 500
/** How many notes the card shows before sending the rest to the manage dialog. */
const SHOWN = 4

export const notesKey = (projectId: number | string) => ['notes', String(projectId)]

/** What a form holds, and the note it is for: the one being added has no id yet. */
type NoteFields = { label: string; body: string }
const EMPTY: NoteFields = { label: '', body: '' }
const NEW = 'new'

/** A note's position below zero is the pin: it sits above the unpinned notes. */
const pinned = (note: ProjectNote) => note.position < 0

/** Key and fetch of the notes, of one project or several (as a request writes them). */
export const notesQuery = (scope: string | number) => ({
  queryKey: notesKey(scope),
  queryFn: () => get<Listing<ProjectNote>>(`/api/projects/${scope}/notes`),
})

export function Notes({
  p,
  onlyFilled = false,
}: {
  p: ProjectSummary
  /** Among other projects: nothing is drawn while there is no note. */
  onlyFilled?: boolean
}) {
  const { t } = useTranslation()
  const projectId = p.project.id
  const key = notesKey(projectId)
  const scope = useContext(BlocksOf)
  const qc = useQueryClient()
  const [managing, setManaging] = useState(false)
  // The notes being written, each with its text. Held here for the card and the dialog both, so closing the
  // dialog leaves a note half written open in the card, and a save the board refuses leaves it as it was.
  const [writing, setWriting] = useState<Record<string, NoteFields>>({})
  const write = (note: string | number, fields: NoteFields) =>
    setWriting((now) => ({ ...now, [note]: fields }))
  const stop = (note: string | number) =>
    setWriting((now) => Object.fromEntries(Object.entries(now).filter(([id]) => id !== String(note))))
  // What was just written stays on the card, also past the few it shows: else it seems not to have been kept.
  const [added, setAdded] = useState<number[]>([])
  const { data, error, isLoading, refetch } = useQuery({
    ...notesQuery(scope ?? projectId),
    select: (list) => itemsOf(list).filter((note) => note.projectId === projectId),
    refetchInterval: 30_000,
  })
  // The form's examples are a developer's: a project of another kind is shown none.
  const kinds = useProjects().data?.find((row) => row.id === projectId)?.kinds
  const examples = kinds !== undefined && hasGitSide(kinds)
  const changed = () => qc.invalidateQueries({ queryKey: key })
  const add = useMutation({
    mutationFn: (input: { label: string; body: string }) =>
      post<ProjectNote>(`/api/projects/${projectId}/notes`, input),
    // The form goes once the list has what it held.
    onSuccess: async (note) => {
      await changed()
      setAdded((ids) => [...ids, note.id])
      stop(NEW)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const change = useMutation({
    mutationFn: ({
      noteId,
      ...input
    }: {
      noteId: number
      label?: string
      body?: string
      pinned?: boolean
      was?: NoteFields
    }) => patch<ProjectNote>(`/api/projects/${projectId}/notes/${noteId}`, input),
    onSuccess: async (_, { noteId, body }) => {
      await changed()
      if (body !== undefined) stop(noteId)
    },
    // Changed since this page last read it: read again, and the notice in the form says so.
    onError: (err) => (wasChangedMeanwhile(err) ? changed() : toast.error(errorMessage(err))),
  })
  const removing = ['note-remove', projectId]
  const remove = useMutation({
    mutationKey: removing,
    mutationFn: (note: ProjectNote) =>
      undoableDelete(note.label, `/api/projects/${projectId}/notes/${note.id}`),
    onSuccess: (gone) => (gone ? changed() : undefined),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const removed = usePending<ProjectNote>(removing)
  const notes = (data ?? []).filter((note) => !removed.some(({ id }) => id === note.id))

  const adding = writing[NEW] !== undefined
  if (onlyFilled && !notes.length && !adding && !error) return null
  const shown = notes.filter((note, i) => i < SHOWN || writing[note.id] || added.includes(note.id))
  // One form per note: the dialog's while it is open, else the card's.
  const row = (note: ProjectNote, inDialog: boolean) => (
    <NoteRow
      key={note.id}
      note={note}
      fields={managing === inDialog ? writing[note.id] : undefined}
      saving={change.isPending}
      onWrite={(fields) => write(note.id, fields)}
      onStop={() => stop(note.id)}
      onSave={(input) =>
        change.mutate({ noteId: note.id, ...input, was: { label: note.label, body: note.body } })
      }
      onPin={() => change.mutate({ noteId: note.id, pinned: !pinned(note) })}
      onDelete={() => remove.mutate(note)}
    />
  )
  const newNote = adding && (
    <NoteForm
      fields={writing[NEW]!}
      saved={EMPTY}
      examples={examples}
      busy={add.isPending}
      onChange={(fields) => write(NEW, fields)}
      onSubmit={() => add.mutate(writing[NEW]!)}
      onCancel={() => stop(NEW)}
    />
  )

  return (
    <Card size="sm" className="lg:order-6 lg:col-span-full">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <StickyNote className="size-4 text-muted-foreground" />{' '}
          <CardHeading>{t('notes.title')}</CardHeading>
          {notes.length > 0 && <TitleCount>{notes.length}</TitleCount>}
          <span className="ml-auto flex items-center gap-1">
            {notes.length > SHOWN && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setManaging(true)}>
                {t('notes.manageAll', { count: notes.length })}
              </Button>
            )}
            {!adding && (
              <Button type="button" variant="outline" size="sm" onClick={() => write(NEW, EMPTY)}>
                <Plus /> {t('notes.add')}
              </Button>
            )}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {isLoading ? (
          <DelayedLoading label={t('loading.notes')}>
            <SkeletonText lines={3} />
          </DelayedLoading>
        ) : error && !data ? (
          // A first load that failed says so; a later failed refetch keeps the notes already shown.
          <PartFailed error={error} onRetry={refetch} />
        ) : !notes.length && !adding ? (
          <EmptyNotes />
        ) : (
          <ul className="space-y-2">{shown.map((note) => row(note, false))}</ul>
        )}
        {!managing && newNote}
      </CardContent>
      <Dialog open={managing} onOpenChange={setManaging}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {t('notes.title')} <TitleCount>{notes.length}</TitleCount>
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            <ul className="space-y-2">{notes.map((note) => row(note, true))}</ul>
            {newNote || (
              <Button type="button" variant="outline" size="sm" onClick={() => write(NEW, EMPTY)}>
                <Plus /> {t('notes.add')}
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  )
}

/** What a note is for, so an empty card still explains the feature. */
function EmptyNotes() {
  const { t } = useTranslation()
  return <p className="text-sm text-muted-foreground">{t('notes.empty')}</p>
}

function NoteRow({
  note,
  fields,
  saving,
  onWrite,
  onStop,
  onSave,
  onPin,
  onDelete,
}: {
  note: ProjectNote
  /** What it is being changed to, while it is. */
  fields: NoteFields | undefined
  saving: boolean
  onWrite: (fields: NoteFields) => void
  onStop: () => void
  onSave: (fields: NoteFields) => void
  onPin: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  if (fields)
    return (
      <li>
        <NoteForm
          fields={fields}
          saved={note}
          busy={saving}
          onChange={onWrite}
          onSubmit={() => onSave(fields)}
          onCancel={onStop}
        />
      </li>
    )
  return (
    <li data-note={note.id} className="rounded-md border p-2">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium">
          {pinned(note) && <Pin className="size-3 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 break-words">{note.label}</span>
        </div>
        <div className="flex shrink-0 items-center">
          <Tip content={pinned(note) ? t('notes.unpinTip') : t('notes.pinTip')}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t(pinned(note) ? 'notes.unpin' : 'notes.pin', { label: note.label })}
              disabled={saving}
              onClick={onPin}
            >
              {pinned(note) ? <PinOff /> : <Pin />}
            </Button>
          </Tip>
          <Tip content={t('postTools.edit')}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('notes.edit', { label: note.label })}
              disabled={saving}
              onClick={() => onWrite({ label: note.label, body: note.body })}
            >
              <Pencil />
            </Button>
          </Tip>
          <Tip content={t('common.delete')}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('notes.delete', { label: note.label })}
              disabled={saving}
              onClick={onDelete}
            >
              <TrashIcon />
            </Button>
          </Tip>
        </div>
      </div>
      <NoteBody>{note.body}</NoteBody>
    </li>
  )
}

/** The start of a line of a list, as it is typed. */
const POINT = /^\s*(?:[-*+]|(\d{1,3}[.)]))\s+/

/** What a block of code stands between: its lines are lines like the others here. */
const FENCE = /^\s*(```|~~~)/

/** A note's text, line by line as it was typed: a note holds steps and commands as often as a sentence. */
function NoteBody({ children }: { children: string }) {
  return (
    <div className="text-sm break-words text-muted-foreground">
      {children
        .split('\n')
        .filter((line) => !FENCE.test(line))
        .map((line, i) => {
          const point = POINT.exec(line)
          return (
            <p key={i} className={cn(!line.trim() && 'h-2', point && 'flex gap-1.5')}>
              {point && <span className="shrink-0">{point[1] ?? '•'}</span>}
              <span className="min-w-0">
                <Markdown inline>{point ? line.slice(point[0].length) : line}</Markdown>
              </span>
            </p>
          )
        })}
    </div>
  )
}

/** A note as one text, to compare two of them and to show what changed. */
const asText = ({ label, body }: NoteFields) => `${label}\n${body}`

/** A label and a body, plain text, with the two limits always in view. */
function NoteForm({
  fields: { label, body },
  saved,
  examples = false,
  busy,
  onChange,
  onSubmit,
  onCancel,
}: {
  fields: NoteFields
  /** What the board has: Cancel and leaving the page ask while the fields differ from it. */
  saved: NoteFields
  /** Hint at the fields with an example rather than with their names. */
  examples?: boolean
  busy: boolean
  onChange: (fields: NoteFields) => void
  onSubmit: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const valid = label.trim().length > 0 && body.trim().length > 0
  const changed = label !== saved.label || body !== saved.body
  // An agent may change the note while it is open here: until something is typed the form follows it, then it says so.
  const [from, setFrom] = useState(asText(saved))
  const mine = asText({ label, body })
  const now = asText(saved)
  useEffect(() => {
    if (now === from || mine !== from) return
    setFrom(now)
    onChange({ label: saved.label, body: saved.body })
  }, [now, from, mine, saved.label, saved.body, onChange])
  const { cancel, question } = useDiscardChanges(changed && !busy, onCancel)
  const onKeyDown = useInlineForm(cancel)
  return (
    <form
      onKeyDown={onKeyDown}
      onKeyDownCapture={submitKey}
      className="space-y-2 rounded-md border p-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && !busy) onSubmit()
      }}
    >
      <div className="space-y-1">
        <Input
          id={`${id}-label`}
          value={label}
          autoFocus
          maxLength={LABEL_MAX}
          aria-label={t('notes.labelAria')}
          placeholder={examples ? t('notes.exampleLabel') : t('notes.labelAria')}
          disabled={busy}
          onChange={(e) => onChange({ label: e.target.value, body })}
        />
        <Room used={label.length} of={LABEL_MAX} />
      </div>
      <div className="space-y-1">
        <Textarea
          id={`${id}-body`}
          value={body}
          maxLength={BODY_MAX}
          aria-label={t('notes.bodyAria')}
          placeholder={examples ? 'pnpm release 0.2.5' : t('notes.bodyAria')} // i18n-ignore: a command
          disabled={busy}
          onChange={(e) => onChange({ label, body: e.target.value })}
        />
        <Room used={body.length} of={BODY_MAX} />
      </div>
      <ChangedMeanwhile from={from} saved={now} mine={mine} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={cancel}>
          {t('common.cancel')}
        </Button>
        <SubmitButton
          size="sm"
          missing={[
            !label.trim() && { label: t('notes.labelAria'), field: `${id}-label` },
            !body.trim() && { label: t('notes.bodyAria'), field: `${id}-body` },
          ]}
          disabled={busy || (saved !== EMPTY && !changed)}
        >
          {busy ? t('postTools.saving') : t('postTools.save')}
        </SubmitButton>
      </div>
      {question}
    </form>
  )
}

/** How much of a field is used, once little of it is left. */
function Room({ used, of }: { used: number; of: number }) {
  if (used < of * 0.8) return null
  return (
    <p className="text-right text-xs text-muted-foreground tabular-nums">
      {used}/{of}
    </p>
  )
}

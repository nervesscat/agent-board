import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Pencil } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useDiscardChanges } from '#/components/DiscardChanges'
import { InstructionsHistory, instructionChangesKey } from '#/components/InstructionsHistory'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { RichEditor } from '#/components/RichEditor'
import { SaveState } from '#/components/SaveState'
import { TitleTip } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, patch } from '#/lib/api'
import { useProject } from '#/lib/project'
import { useAnchor, useReveal } from '#/lib/reveal'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/projects/$id/instructions')({
  component: InstructionsPage,
  // Another project's instructions are a new page: an edit never follows to it.
  remountDeps: ({ params }) => params.id,
})

function InstructionsPage() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const { data, error } = useProject(id)
  // Read after mount: the project may answer before React has hydrated this page, whose server had none.
  const hydrated = useHydrated()
  const p = hydrated ? data : undefined
  const [editing, setEditing] = useState(false)
  // A link into the history (#instructions-history) lands on it on an in-app navigation too.
  useReveal(useAnchor(), { page: id, ready: p !== undefined })
  return (
    <div className="max-w-3xl space-y-6">
      <section aria-label={t('instructions.sectionLabel')} className="space-y-3">
        <div className="flex min-h-7 items-center justify-between gap-3">
          <TitleTip
            as="h1"
            title={t('instructions.pageTitle')}
            about={t('instructions.pageDescription')}
            className="text-xl font-semibold tracking-tight"
          />
          {p && !editing && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(true)}>
              <Pencil data-icon="inline-start" /> {t('instructions.edit')}
            </Button>
          )}
        </div>
        {p ? (
          <Instructions projectId={id} saved={p.instructions} editing={editing} onEditing={setEditing} />
        ) : (
          !error && (
            <DelayedLoading label={t('loading.instructions')}>
              <div className="rounded-md border p-4">
                <SkeletonText lines={8} />
              </div>
            </DelayedLoading>
          )
        )}
      </section>
      <InstructionsHistory projectId={id} />
    </div>
  )
}

/**
 * The project's instructions, edited in place like a ticket's: they read as rendered markdown, and
 * the editor stores markdown, which is what agents get. Unsaved changes are not lost by accident:
 * Cancel, Esc, leaving the page or closing the tab ask first.
 */
function Instructions({
  projectId,
  saved,
  editing,
  onEditing: setEditing,
}: {
  projectId: string
  saved: string
  /** Whether the editor is open: the page's title row has the button that opens it. */
  editing: boolean
  onEditing: (editing: boolean) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [body, setBody] = useState(saved)
  // The editor opens on the text as it is stored now, whichever button opened it.
  const [wasEditing, setWasEditing] = useState(editing)
  if (editing !== wasEditing) {
    setWasEditing(editing)
    if (editing) setBody(saved)
  }
  const dirty = editing && body !== saved
  const { cancel, question } = useDiscardChanges(dirty, () => setEditing(false), {
    why: t('instructions.discardDescription'),
  })
  const save = useMutation({
    mutationFn: (instructions: string) => patch(`/api/projects/${projectId}`, { instructions }),
    onSuccess: async () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: instructionChangesKey(projectId) })
      // Back to reading once the saved text is the one shown.
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      setEditing(false)
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const open = () => setEditing(true)
  const submit = () => {
    if (save.isPending) return
    if (body === saved) setEditing(false)
    else save.mutate(body)
  }
  return (
    <>
      {editing ? (
        <div className="space-y-2">
          <RichEditor
            value={body}
            onChange={setBody}
            onSubmit={submit}
            onCancel={cancel}
            autoFocus
            minHeight="min-h-64"
            label={t('instructions.sectionLabel')}
            placeholder={t('instructions.placeholder')}
          />
          <div className="flex items-center justify-end gap-2">
            <SaveState dirty={dirty} className="mr-auto" />
            <Button type="button" variant="ghost" size="sm" onClick={cancel}>
              {t('instructions.cancel')}
            </Button>
            <Tip content={t('instructions.saveHint')}>
              <Button type="button" size="sm" onClick={submit} disabled={!dirty || save.isPending}>
                {save.isPending ? t('instructions.saving') : t('instructions.save')}
              </Button>
            </Tip>
          </div>
        </div>
      ) : saved ? (
        // Clicking the text edits it; a link inside still opens.
        <Tip content={t('instructions.clickToEdit')}>
          <div
            role="button"
            tabIndex={0}
            className="cursor-text rounded-md border p-4 hover:bg-muted/30"
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest('a, img')) open()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') open()
            }}
          >
            <Markdown>{saved}</Markdown>
          </div>
        </Tip>
      ) : (
        <button
          type="button"
          onClick={open}
          className="w-full rounded-md border border-dashed p-4 text-left text-sm text-muted-foreground hover:text-foreground"
        >
          {t('instructions.empty')}
        </button>
      )}
      {question}
    </>
  )
}

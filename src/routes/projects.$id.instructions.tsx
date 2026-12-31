import { useMutation, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Pencil } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ChangedMeanwhile } from '#/components/ChangedMeanwhile'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { Empty } from '#/components/Empty'
import { InstructionsHistory, instructionChangesKey } from '#/components/InstructionsHistory'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { PAGE_TITLE } from '#/components/PageTitle'
import { RichEditor, SAVE_BAR, SAVE_BAR_ROOM } from '#/components/RichEditor'
import { SaveState } from '#/components/SaveState'
import { TitleTip } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { ProjectMap } from '#/components/ProjectMap'
import { ProjectsPage } from '#/components/ProjectsPage'
import { isCombined } from '#/lib/combined'
import { errorMessage, patch } from '#/lib/api'
import { FocusBack } from '#/lib/inlineForm'
import { hasGitSide } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import { useAnchor, useReveal } from '#/lib/reveal'
import { useSharedText, wasChangedMeanwhile } from '#/lib/sharedText'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/projects/$id/instructions')({ component: InstructionsPageRoute })

function InstructionsPageRoute() {
  const { id } = Route.useParams()
  return isCombined(id) ? <ProjectsPage scope={id} page="nav.instructions" /> : <InstructionsPage />
}

function InstructionsPage() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const { data, error } = useProject(id)
  // Read after mount: the project may answer before React has hydrated this page (the layout around it asks
  // first), and what is drawn from it would not match the page the server sent, which had no project yet.
  const hydrated = useHydrated()
  const p = hydrated ? data : undefined
  // A link into the history (#instructions-history) lands on it on an in-app navigation too.
  useReveal(useAnchor(), { page: id, ready: p !== undefined })
  return (
    <div className="max-w-3xl space-y-6">
      {/* A new editor per project: an edit never follows the page to another one. */}
      {p ? (
        <Instructions key={id} projectId={id} saved={p.instructions} />
      ) : (
        <InstructionsSection>
          {error ? (
            <LoadFailed error={error} />
          ) : (
            <DelayedLoading label={t('loading.instructions')} room="h-46">
              <div className="rounded-lg border p-4">
                <SkeletonText lines={8} />
              </div>
            </DelayedLoading>
          )}
        </InstructionsSection>
      )}
      {/* Under the text it is the history of: not first on an empty page. */}
      <div hidden={!hydrated}>
        <InstructionsHistory key={`history-${id}`} projectId={id} />
      </div>
      {/* What a UI draft is made from: only a project with a front end has one. */}
      {p && hasGitSide(p.kinds) && <ProjectMap key={`map-${id}`} projectId={id} />}
    </div>
  )
}

/** The page's title, with what stands at its end, over the text. */
function InstructionsSection({ action, children }: { action?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <section aria-label={t('instructions.sectionLabel')} className="space-y-4">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <TitleTip
          as="h1"
          heading={t('instructions.pageTitle')}
          about={t('instructions.pageDescription')}
          className={PAGE_TITLE}
        />
        {action}
      </div>
      {children}
    </section>
  )
}

/**
 * The project's instructions, edited in place like a ticket's: they read as rendered markdown, and
 * the editor stores markdown, which is what agents get. Unsaved changes are not lost by accident:
 * Cancel, Esc, leaving the page or closing the tab ask first.
 */
function Instructions({ projectId, saved }: { projectId: string; saved: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // An orchestrator may rewrite them while a person has them open: src/lib/sharedText.ts.
  const { editing, text: body, setText: setBody, from, edit: open, close, dirty } = useSharedText(saved)
  const { cancel, question } = useDiscardChanges(dirty, close, {
    why: t('instructions.discardDescription'),
  })
  const save = useMutation({
    mutationFn: (instructions: string) =>
      patch(`/api/projects/${projectId}`, { instructions, instructionsWas: saved }),
    onSuccess: async () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: instructionChangesKey(projectId) })
      // Back to reading once the saved text is the one shown.
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      close()
      toast.success(t('common.saved'))
    },
    // Changed since this page last read them: read again, and the notice over the editor says so.
    onError: (err) =>
      wasChangedMeanwhile(err)
        ? qc.invalidateQueries({ queryKey: ['project', projectId] })
        : toast.error(errorMessage(err)),
  })
  const submit = () => {
    if (save.isPending) return
    if (body === saved) close()
    else save.mutate(body)
  }
  return (
    <InstructionsSection
      action={
        !editing && (
          <Button type="button" variant="outline" size="sm" onClick={open}>
            <Pencil data-icon="inline-start" /> {t('instructions.edit')}
          </Button>
        )
      }
    >
      {editing ? (
        <div className="space-y-2">
          <FocusBack />
          <RichEditor
            value={body}
            onChange={setBody}
            onSubmit={submit}
            onCancel={cancel}
            autoFocus
            minHeight="min-h-64"
            caretRoom={SAVE_BAR_ROOM}
            label={t('instructions.sectionLabel')}
            placeholder={t('instructions.placeholder')}
          />
          <ChangedMeanwhile from={from} saved={saved} mine={body} />
          <div className={SAVE_BAR}>
            <SaveState dirty={dirty} className="mr-auto" />
            <Button type="button" variant="ghost" size="sm" onClick={cancel}>
              {t('common.cancel')}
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
        <Empty onClick={open}>{t('instructions.empty')}</Empty>
      )}
      {question}
    </InstructionsSection>
  )
}

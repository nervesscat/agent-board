import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ChangedMeanwhile } from '#/components/ChangedMeanwhile'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { Empty } from '#/components/Empty'
import { LoadFailed } from '#/components/LoadProblem'
import { Markdown } from '#/components/Markdown'
import { RichEditor, SAVE_BAR, SAVE_BAR_ROOM } from '#/components/RichEditor'
import { SaveState } from '#/components/SaveState'
import { TitleTip } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { nameParts } from '#/lib/actorName'
import { errorMessage, put } from '#/lib/api'
import { ago } from '#/lib/format'
import { FocusBack } from '#/lib/inlineForm'
import { readThrough } from '#/lib/kept'
import { useSharedText, wasChangedMeanwhile } from '#/lib/sharedText'
import type { ProjectMapView } from '#/server/projectMap'

const mapQuery = (projectId: string) => ({
  queryKey: ['project-map', projectId] as const,
  queryFn: readThrough<ProjectMapView>(`/api/projects/${projectId}/map`),
})

/**
 * The project's map: where its pages, shared parts, styles and texts are, for the agents that make a UI draft. They
 * write it and correct it; a person can too, as they do the instructions above it.
 */
export function ProjectMap({ projectId }: { projectId: string }) {
  const { data, error } = useQuery(mapQuery(projectId))
  if (error && !data) return <LoadFailed error={error} />
  return data ? <Map projectId={projectId} map={data} /> : null
}

function Map({ projectId, map }: { projectId: string; map: ProjectMapView }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { queryKey } = mapQuery(projectId)
  const saved = map.body
  const { editing, text, setText, from, edit, close, dirty } = useSharedText(saved)
  const { cancel, question } = useDiscardChanges(dirty, close, { why: t('projectMap.discard') })
  const save = useMutation({
    mutationFn: (body: string) =>
      put<ProjectMapView>(`/api/projects/${projectId}/map`, { body, was: map.updatedAt }),
    onSuccess: (next) => {
      qc.setQueryData(queryKey, next)
      close()
      toast.success(t('common.saved'))
    },
    // Changed since this page last read it: read again, and the notice over the editor says so.
    onError: (err) =>
      wasChangedMeanwhile(err) ? qc.invalidateQueries({ queryKey }) : toast.error(errorMessage(err)),
  })
  const submit = () => {
    if (save.isPending) return
    if (dirty) save.mutate(text)
    else close()
  }
  return (
    <section id="project-map" aria-label={t('projectMap.title')} className="space-y-3">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <TitleTip
          as="h2"
          heading={t('projectMap.title')}
          about={t('projectMap.about')}
          className="text-sm font-medium"
        />
        {!editing && saved && (
          <Button type="button" variant="outline" size="sm" onClick={edit}>
            <Pencil data-icon="inline-start" /> {t('instructions.edit')}
          </Button>
        )}
      </div>
      {editing ? (
        <div className="space-y-2">
          <FocusBack />
          <RichEditor
            value={text}
            onChange={setText}
            onSubmit={submit}
            onCancel={cancel}
            autoFocus
            minHeight="min-h-32"
            caretRoom={SAVE_BAR_ROOM}
            label={t('projectMap.title')}
            placeholder={t('projectMap.placeholder')}
          />
          <ChangedMeanwhile from={from} saved={saved} mine={text} />
          <div className={SAVE_BAR}>
            <SaveState dirty={dirty} className="mr-auto" />
            <Button type="button" variant="ghost" size="sm" onClick={cancel}>
              {t('common.cancel')}
            </Button>
            <Tip content={t('instructions.saveHint')}>
              <Button type="button" size="sm" onClick={submit} disabled={!dirty} pending={save.isPending}>
                {save.isPending ? t('instructions.saving') : t('instructions.save')}
              </Button>
            </Tip>
          </div>
        </div>
      ) : saved ? (
        <>
          {/* As the instructions above it: clicking the text edits it; a link inside still opens. */}
          <Tip content={t('instructions.clickToEdit')}>
            <div
              role="button"
              tabIndex={0}
              className="cursor-text rounded-md border p-4 hover:bg-muted/30"
              onClick={(e) => {
                if (!(e.target as HTMLElement).closest('a, img')) edit()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') edit()
              }}
            >
              <Markdown>{saved}</Markdown>
            </div>
          </Tip>
          <p className="text-xs text-muted-foreground">
            {t('decisionChart.changedBy', { name: nameParts(map.updatedBy).leaf, when: ago(map.updatedAt) })}
          </p>
        </>
      ) : (
        <Empty onClick={edit}>{t('projectMap.empty')}</Empty>
      )}
      {question}
    </section>
  )
}

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ChangedMeanwhile } from '#/components/ChangedMeanwhile'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { Markdown } from '#/components/Markdown'
import { ResetToDefault } from '#/components/ResetToDefault'
import { EditableText } from '#/components/EditableText'
import { RichEditor } from '#/components/RichEditor'
import { TitleTip } from '#/components/TitleTip'
import { refreshReports } from '#/components/daily/refresh'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Label } from '#/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Textarea } from '#/components/ui/textarea'
import { errorMessage, patch, type ReportSettingsView } from '#/lib/api'
import { composing } from '#/lib/composing'
import type { ReportFormat } from '#/lib/constants'
import { DEFAULT_REPORT_TEMPLATE, templateHeadings } from '#/lib/reportTemplate'
import { useSharedText, wasChangedMeanwhile } from '#/lib/sharedText'
import { submitKey } from '#/lib/submitKey'
import type { TextPlace } from '#/lib/textPlace'

/**
 * What the report must say and how (the prompt), whether it is a text or a file, and the shape a
 * generated one takes (the template). The prompt and the template are edited and saved each on its own.
 */
export function ReportPromptSettings({
  projectId,
  settings,
}: {
  projectId: number
  settings: ReportSettingsView
}) {
  return (
    <div className="space-y-6">
      <PromptSettings projectId={projectId} settings={settings} />
      <TemplateSettings projectId={projectId} settings={settings} />
    </div>
  )
}

function PromptSettings({ projectId, settings }: { projectId: number; settings: ReportSettingsView }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [startAt, setStartAt] = useState<TextPlace | null>(null)
  const open = (place: TextPlace | null) => {
    setStartAt(place)
    setEditing(true)
  }

  return (
    <div role="group" aria-label={t('reportSettings.prompt')} className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium">{t('reportSettings.prompt')}</h3>
        {!editing && (
          <Button type="button" variant="outline" size="xs" className="ml-auto" onClick={() => open(null)}>
            <Pencil data-icon="inline-start" /> {t('reportSettings.edit')}
          </Button>
        )}
      </div>
      {editing ? (
        <PromptForm
          projectId={projectId}
          settings={settings}
          startAt={startAt}
          onDone={() => setEditing(false)}
        />
      ) : settings.prompt ? (
        <EditableText tip={t('reportSettings.clickToEdit')} onEdit={open}>
          <Markdown>{settings.prompt}</Markdown>
        </EditableText>
      ) : (
        <button
          type="button"
          onClick={() => open(null)}
          className="text-left text-sm text-muted-foreground hover:text-foreground"
        >
          {t('reportSettings.noPrompt')}
        </button>
      )}
    </div>
  )
}

/** The prompt and the format, edited together; nothing is kept until Save. */
function PromptForm({
  projectId,
  settings,
  startAt,
  onDone,
}: {
  projectId: number
  settings: ReportSettingsView
  startAt: TextPlace | null
  onDone: () => void
}) {
  const { t } = useTranslation()
  const FORMATS: Record<ReportFormat, string> = {
    text: t('reportSettings.formatText'),
    file: t('reportSettings.formatFile'),
  }
  const qc = useQueryClient()
  const { text: prompt, setText: setPrompt, from } = useSharedText(settings.prompt, true)
  const [format, setFormat] = useState<ReportFormat>(settings.format)
  const save = useMutation({
    mutationFn: () =>
      patch(`/api/projects/${projectId}/report-settings`, { prompt, format, promptWas: settings.prompt }),
    onSuccess: async () => {
      await refreshReports(qc, projectId)
      onDone()
    },
    // Changed since this page last read it: read again, and the notice over the editor says so.
    onError: (err) =>
      wasChangedMeanwhile(err) ? refreshReports(qc, projectId) : toast.error(errorMessage(err)),
  })
  const submit = () => !save.isPending && save.mutate()
  const changed = prompt !== settings.prompt || format !== settings.format
  const { cancel, question } = useDiscardChanges(changed && !save.isPending, onDone)

  return (
    <div className="space-y-3">
      <RichEditor
        value={prompt}
        onChange={setPrompt}
        onSubmit={submit}
        onCancel={cancel}
        autoFocus
        startAt={startAt}
        minHeight="min-h-40"
        label={t('reportSettings.promptLabel')}
        placeholder={t('reportSettings.promptPlaceholder')}
      />
      <ChangedMeanwhile from={from} saved={settings.prompt} mine={prompt} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="report-format" className="text-xs">
            {t('reportSettings.as')}
          </Label>
          <Select value={format} onValueChange={(v) => setFormat(v as ReportFormat)} items={FORMATS}>
            <SelectTrigger id="report-format" size="sm" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(FORMATS).map(([k, v]) => (
                <SelectItem key={k} value={k}>
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {t('common.cancel')}
          </Button>
          <Button type="button" size="sm" onClick={submit} disabled={save.isPending}>
            {save.isPending ? t('reportSettings.saving') : t('reportSettings.save')}
          </Button>
        </div>
      </div>
      {question}
    </div>
  )
}

/** Said under a template with no headings: a report made from it is not held to any. */
function NoHeadings({ template }: { template: string }) {
  const { t } = useTranslation()
  if (templateHeadings(template).length) return null
  return <p className="text-xs wrap-anywhere text-muted-foreground">{t('reportSettings.noHeadings')}</p>
}

/** The markdown skeleton a generated report must fill: its headings, in order, are the sections. */
function TemplateSettings({ projectId, settings }: { projectId: number; settings: ReportSettingsView }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const {
    editing,
    text: draft,
    setText: setDraft,
    from,
    edit,
    close,
    dirty: changed,
  } = useSharedText(settings.template)
  const save = useMutation({
    mutationFn: (template: string) =>
      patch(`/api/projects/${projectId}/report-settings`, { template, templateWas: settings.template }),
    onSuccess: async () => {
      await refreshReports(qc, projectId)
      close()
    },
    onError: (err) =>
      wasChangedMeanwhile(err) ? refreshReports(qc, projectId) : toast.error(errorMessage(err)),
  })
  const { cancel, question } = useDiscardChanges(changed && !save.isPending, close)

  return (
    <div role="group" aria-label={t('reportSettings.template')} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <TitleTip
          as="h3"
          heading={t('reportSettings.template')}
          about={t('reportSettings.templateAbout')}
          className="text-sm font-medium"
        />
        {settings.templateIsDefault && <Badge variant="secondary">{t('reportSettings.theDefault')}</Badge>}
        {!editing && (
          <Button type="button" variant="outline" size="xs" className="ml-auto" onClick={edit}>
            <Pencil data-icon="inline-start" /> {t('reportSettings.edit')}
          </Button>
        )}
      </div>
      {!editing ? (
        <>
          <pre className="max-h-64 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
            {settings.template}
          </pre>
          <NoHeadings template={settings.template} />
        </>
      ) : (
        <form
          className="space-y-2"
          onKeyDownCapture={submitKey}
          onSubmit={(e) => {
            e.preventDefault()
            if (!save.isPending) save.mutate(draft)
          }}
        >
          <Textarea
            aria-label={t('reportSettings.templateLabel')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !composing(e)) cancel()
            }}
            autoFocus
            spellCheck={false}
            className="min-h-40 font-mono md:text-xs"
          />
          <NoHeadings template={draft} />
          <ChangedMeanwhile from={from} saved={settings.template} mine={draft} />
          <div className="flex flex-wrap gap-2">
            {draft !== DEFAULT_REPORT_TEMPLATE && (
              <ResetToDefault onClick={() => setDraft(DEFAULT_REPORT_TEMPLATE)} />
            )}
            <div className="ml-auto flex gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={save.isPending}>
                {save.isPending ? t('reportSettings.saving') : t('reportSettings.save')}
              </Button>
            </div>
          </div>
          {question}
        </form>
      )}
    </div>
  )
}

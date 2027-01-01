import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import { SECTION_TITLE, TitleTip } from '#/components/TitleTip'
import { CODE_FIELD } from '#/lib/codeField'
import { errorMessage, get, patch, put } from '#/lib/api'
import { stamp } from '#/lib/format'
import { useProject } from '#/lib/project'
import { RESUME_COMMAND_MAX, RESUME_PRESETS, RESUME_TIMEOUT, resumeCommandProblem } from '#/lib/resume'
import { useUnsaved } from '#/lib/unsaved'
import { useEdited } from '#/lib/useEdited'

/**
 * The project's resume: a template the board ships (an agent may pick it) or a free-text command only the
 * human writes. What the board runs on its own machine to continue a ticket once the human answers a decision
 * card or moves it from blocked or review back to an active stage. A free-text command wins over the template.
 * Its own section of the project's settings.
 */
export function ResumeSettings({ projectId }: { projectId: string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: p } = useProject(projectId)
  const { data: tools } = useQuery({
    queryKey: ['resume-tools'],
    queryFn: () => get<{ id: string; binary: string; found: boolean }[]>('/api/resume/tools'),
  })
  const { data: templates } = useQuery({
    queryKey: ['resume-templates'],
    queryFn: () => get<{ id: string; name: string; found: boolean }[]>('/api/resume/templates'),
  })
  const pickTemplate = useMutation({
    mutationFn: (template: string | null) =>
      put<{ resumeTemplate: string }>(`/api/projects/${projectId}/resume-template`, { template }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      void qc.invalidateQueries({ queryKey: ['ticket-resume'] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const [command, setCommand] = useEdited(p?.resumeCommand ?? '')
  const [minutesText, setMinutesText] = useEdited(String(p?.resumeTimeoutMinutes ?? RESUME_TIMEOUT.default))
  const minutes = Number(minutesText)
  const timeoutOk =
    Number.isInteger(minutes) && minutes >= RESUME_TIMEOUT.min && minutes <= RESUME_TIMEOUT.max
  const problem = resumeCommandProblem(command)
  const dirty =
    !!p && (command.trim() !== p.resumeCommand || (timeoutOk && minutes !== p.resumeTimeoutMinutes))
  const save = useMutation({
    mutationFn: () =>
      patch<{ resumeCommand: string; resumeTimeoutMinutes: number }>(`/api/projects/${projectId}`, {
        // Only what was edited: the other one may have changed on the board since it was read.
        ...(command.trim() !== p?.resumeCommand ? { resumeCommand: command.trim() } : {}),
        ...(minutes !== p?.resumeTimeoutMinutes ? { resumeTimeoutMinutes: minutes } : {}),
      }),
    onSuccess: async (row) => {
      setCommand(row.resumeCommand)
      setMinutesText(String(row.resumeTimeoutMinutes))
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      void qc.invalidateQueries({ queryKey: ['ticket-resume'] })
      toast.success(t('common.saved'))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const changed =
    !!p && (command.trim() !== p.resumeCommand || minutesText !== String(p.resumeTimeoutMinutes))
  useUnsaved(t('resumeSettings.title'), changed && !save.isPending)
  if (!p) return null
  return (
    <section id="resume" aria-label={t('resumeSettings.title')} className="max-w-3xl scroll-mt-16 space-y-3">
      <TitleTip
        heading={t('resumeSettings.title')}
        about={t('resumeSettings.about')}
        className={SECTION_TITLE}
      />
      <form
        className="space-y-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty && !problem && timeoutOk && !save.isPending) save.mutate()
        }}
      >
        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <Label htmlFor="resume-command">{t('resumeSettings.command')}</Label>
            <InfoTip
              label={t('infoTip.about', { name: t('resumeSettings.command') })}
              text={<Trans i18nKey="resumeSettings.intro" components={{ code: <code /> }} />}
            />
          </div>
          <Input
            id="resume-command"
            className="font-mono"
            {...CODE_FIELD}
            placeholder={t('resumeSettings.commandPlaceholder')}
            maxLength={RESUME_COMMAND_MAX}
            value={command}
            aria-invalid={!!problem}
            onChange={(e) => setCommand(e.target.value)}
          />
          {/* Under the field they fill, by name: above it they read as the same choice as the templates below. */}
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-labelledby="resume-presets-name"
          >
            <span id="resume-presets-name" className="text-xs text-muted-foreground">
              {t('resumeSettings.presets')}
            </span>
            {RESUME_PRESETS.map((preset) => {
              const found = tools?.find((tool) => tool.id === preset.id)?.found
              return (
                <Button
                  key={preset.id}
                  type="button"
                  variant={command.trim() === preset.command ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => setCommand(preset.command)}
                >
                  {preset.name}
                  {found === false && (
                    <Badge variant="outline" className="ml-1">
                      {t('resumeSettings.notFound')}
                    </Badge>
                  )}
                </Button>
              )
            })}
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="resume-timeout">{t('resumeSettings.timeout')}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="resume-timeout"
              type="number"
              inputMode="numeric"
              min={RESUME_TIMEOUT.min}
              max={RESUME_TIMEOUT.max}
              step={1}
              className="w-32"
              value={minutesText}
              aria-invalid={!timeoutOk}
              onChange={(e) => setMinutesText(e.target.value)}
            />
            <Button type="submit" size="sm" disabled={!dirty || !!problem || !timeoutOk || save.isPending}>
              {save.isPending ? t('resumeSettings.saving') : t('resumeSettings.save')}
            </Button>
            <span
              className={`text-xs ${problem || !timeoutOk ? 'text-destructive' : 'text-muted-foreground'}`}
              aria-live="polite"
            >
              {problem ??
                (!timeoutOk
                  ? t('resumeSettings.timeoutProblem', { min: RESUME_TIMEOUT.min, max: RESUME_TIMEOUT.max })
                  : dirty
                    ? t('projectSettings.unsaved')
                    : !command.trim() && !p.resumeTemplate && t('resumeSettings.off'))}
            </span>
          </div>
        </div>
      </form>
      <div className="space-y-2 rounded-lg border p-3">
        <div className="flex items-center gap-1.5">
          <h3 className="text-sm font-medium">{t('resumeSettings.templateTitle')}</h3>
          <InfoTip
            label={t('infoTip.about', { name: t('resumeSettings.templateTitle') })}
            text={t('resumeSettings.templateIntro')}
          />
        </div>
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label={t('resumeSettings.templateTitle')}
        >
          {templates?.map((tpl) => {
            const on = p.resumeTemplate === tpl.id
            return (
              <Tip
                key={tpl.id}
                content={
                  on &&
                  p.resumeTemplateBy &&
                  t('ticketPage.summaryBy', { name: p.resumeTemplateBy, when: stamp(p.resumeTemplateAt) })
                }
              >
                <Button
                  type="button"
                  variant={on ? 'secondary' : 'outline'}
                  size="sm"
                  aria-pressed={on}
                  disabled={pickTemplate.isPending}
                  onClick={() => pickTemplate.mutate(tpl.id)}
                >
                  {tpl.name}
                  {!tpl.found && (
                    <Badge variant="outline" className="ml-1">
                      {t('resumeSettings.notFound')}
                    </Badge>
                  )}
                </Button>
              </Tip>
            )
          })}
          <Button
            type="button"
            variant={p.resumeTemplate ? 'outline' : 'secondary'}
            size="sm"
            aria-pressed={!p.resumeTemplate}
            disabled={pickTemplate.isPending}
            onClick={() => p.resumeTemplate && pickTemplate.mutate(null)}
          >
            {t('resumeSettings.templateOff')}
          </Button>
        </div>
        {p.resumeTemplate && p.resumeCommand.trim() && (
          <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
            {t('resumeSettings.templateCommandWins')}
          </p>
        )}
      </div>
    </section>
  )
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { SECTION_TITLE, TitleTip } from '#/components/TitleTip'
import { Switch } from '#/components/ui/switch'
import { ALERT_GROUPS } from '#/lib/alerts'
import { alertGroupLabel } from '#/lib/alertText'
import { type AlertTypeView, del, errorMessage, get, put } from '#/lib/api'

/**
 * The alerts this board can raise, by group, each with a switch for whether this project shows it in
 * its notification center. Turning one off only hides it here: the board still checks, and other
 * projects keep theirs. A group with no alert of this project's is left out.
 */
export function NotificationSettings({ projectId }: { projectId: string }) {
  const { t: tr } = useTranslation()
  const qc = useQueryClient()
  const key = ['alert-types', projectId] as const
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => get<AlertTypeView[]>(`/api/projects/${projectId}/alert-types`),
  })
  const turn = (type: string, muted: boolean) =>
    qc.setQueryData<AlertTypeView[]>(key, (rows) => rows?.map((r) => (r.type === type ? { ...r, muted } : r)))
  const toggle = useMutation({
    mutationFn: ({ type, muted }: { type: string; muted: boolean }) =>
      muted
        ? put(`/api/projects/${projectId}/alert-mutes/${type}`)
        : del(`/api/projects/${projectId}/alert-mutes/${type}`),
    mutationKey: ['alert-mutes', projectId],
    // One after the other: on and off again reach the board in that order.
    scope: { id: `alert-mutes ${projectId}` },
    // The switch turns at once, and goes back if the board refuses it. The others stay on, to be pressed too.
    onMutate: async ({ type, muted }) => {
      await qc.cancelQueries({ queryKey: key })
      turn(type, muted)
    },
    onError: (err, { type, muted }) => {
      turn(type, !muted)
      toast.error(errorMessage(err))
    },
    // Read again after the last of them: an answer before that would turn a switch back for a moment.
    onSettled: async () => {
      if (qc.isMutating({ mutationKey: ['alert-mutes', projectId] }) > 1) return
      await qc.invalidateQueries({ queryKey: key })
      await qc.invalidateQueries({ queryKey: ['notifications', projectId] })
    },
  })
  const types = (data ?? []).filter((t) => t.applies)
  return (
    <section
      id="notifications"
      aria-label={tr('notificationSettings.title')}
      className="max-w-3xl scroll-mt-16 space-y-3"
    >
      <TitleTip
        heading={tr('notificationSettings.title')}
        about={tr('notificationSettings.intro')}
        className={SECTION_TITLE}
      />
      {data === undefined ? null : (
        <div className="space-y-4">
          {ALERT_GROUPS.map((group) => {
            const inGroup = types.filter((t) => t.group === group)
            if (!inGroup.length) return null
            return (
              <div key={group} role="group" aria-label={alertGroupLabel(group)} className="space-y-1">
                <h3 className="text-sm font-medium">{alertGroupLabel(group)}</h3>
                <div className="divide-y rounded-lg border">
                  {inGroup.map((t) => (
                    <div
                      key={t.type}
                      className="flex items-center gap-3 px-3 py-2"
                      // The whole row is one target, as it was: a click on its blank space or its title turns the
                      // switch, and a click on the switch or the info icon does what those do.
                      onClick={(event) => {
                        if ((event.target as HTMLElement).closest('[role="switch"], button')) return
                        toggle.mutate({ type: t.type, muted: !t.muted })
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 text-sm font-medium">
                          {/* The info icon stays outside the title, so the switch's name is the title alone. */}
                          <span>{t.label}</span>
                          <InfoTip label={tr('infoTip.about', { name: t.label })} text={t.description} />
                        </span>
                      </span>
                      <Switch
                        checked={!t.muted}
                        aria-label={tr('notificationSettings.show', { label: t.label })}
                        onCheckedChange={(on) => toggle.mutate({ type: t.type, muted: !on })}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

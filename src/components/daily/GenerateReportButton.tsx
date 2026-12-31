import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle, Sparkles } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { refreshReports } from '#/components/daily/refresh'
import { HostToolFix } from '#/components/HostToolFix'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, post, type HostTools, type ReportList, type ReportView } from '#/lib/api'
import { hostToolText } from '#/lib/hostToolText'

/**
 * Asks claude for the report of `period` (from the prompt, the template and the period's activity),
 * stored as a new version. `period` is null while the project has no period to report (cadence off);
 * `list` is the card's report list, with `generating` and `generateError`. The run is the server's: a
 * page that comes back while it lasts shows it busy, and why the last one failed shows here until one
 * succeeds. claude missing leaves the button off, with the reason and the fix in words here: it is
 * this page's feature that needs it, so the banner stays out of it.
 */
export function GenerateReportButton({
  projectId,
  period,
  list,
}: {
  projectId: number
  period: string | null
  list: ReportList | undefined
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: tools } = useQuery({
    queryKey: ['host-tools'],
    queryFn: () => get<HostTools>('/api/host-tools'),
    staleTime: 60_000,
  })
  const generate = useMutation({
    mutationFn: () => post<ReportView>(`/api/projects/${projectId}/reports/generate`, { period }),
    // The project's report lists say it is being written from now on, before the server is asked: a
    // read racing the request would say it is not, and a page left and come back to would show that.
    // While a list says so, the card reads it closely, and so learns when the report lands.
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ['reports', projectId] })
      qc.setQueriesData<ReportList | ReportView[]>({ queryKey: ['reports', projectId] }, (old) =>
        old && !Array.isArray(old) ? { ...old, generating: period, generateError: null } : old,
      )
    },
    onSuccess: () => toast.success(t('generateReport.wrote')),
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => void refreshReports(qc, projectId),
  })

  const busy = generate.isPending || Boolean(list?.generating)
  const why = !list
    ? t('generateReport.loading')
    : !list.enabled
      ? t('generateReport.off')
      : list.format === 'file'
        ? t('generateReport.file')
        : !period
          ? t('generateReport.none')
          : null
  const failed =
    !busy && list?.generateError && list.generateError.period === period ? list.generateError : null
  const claude = tools?.tools.find((x) => x.name === 'claude')
  const missing = claude && !claude.ok ? t('generateReport.fix', hostToolText(claude, t)) : null

  return (
    <div className="flex min-w-0 flex-col items-end gap-1">
      {/* The reason is on the wrapper: a disabled button takes no pointer, so shows no tooltip. */}
      <Tip content={why ?? missing ?? t('generateReport.tip')}>
        <span className="inline-flex">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy || Boolean(why) || Boolean(missing)}
            aria-description={why ?? missing ?? undefined}
            onClick={() => generate.mutate()}
          >
            {busy ? (
              <>
                <LoaderCircle data-icon="inline-start" className="animate-spin" />{' '}
                {t('generateReport.writing')}
              </>
            ) : (
              <>
                <Sparkles data-icon="inline-start" /> {t('generateReport.generate')}
              </>
            )}
          </Button>
        </span>
      </Tip>
      {missing && (
        <p className="max-w-full text-right text-xs wrap-anywhere text-muted-foreground">
          <HostToolFix>{missing}</HostToolFix>
        </p>
      )}
      {failed && (
        <p role="alert" className="max-w-full text-right sm:max-w-80 text-xs wrap-anywhere text-destructive">
          {t('generateReport.failed', { message: failed.message })}
        </p>
      )}
    </div>
  )
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Copy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { SECTION_TITLE } from '#/components/TitleTip'
import { Markdown } from '#/components/Markdown'
import { Badge } from '#/components/ui/badge'
import { Button, buttonVariants } from '#/components/ui/button'
import { Label } from '#/components/ui/label'
import { Progress } from '#/components/ui/progress'
import { Switch } from '#/components/ui/switch'
import { Tip } from '#/components/ui/tooltip'
import { errorMessage, get, type Me, patch, post } from '#/lib/api'
import { shared } from '#/i18n'
import { ago } from '#/lib/format'
import {
  forgetUpdateMemory,
  recallUpdateMemory,
  rememberUpdateInstalled,
  subscribeUpdateMemory,
} from '#/lib/updateCard'
import {
  type CheckoutUpdates,
  type DesktopUpdates,
  RELEASES_PAGE,
  UPDATE_IN_PROGRESS,
  type UpdateSettings,
  type UpdatesState,
  updateOffered,
} from '#/lib/updates'
import { useHydrated } from '#/lib/useHydrated'
import { useRepeatGuard } from '#/lib/useRepeatGuard'
import { cn } from 'cn'

/** How often the page reads the state again while nothing is under way: a check of the app's own shows. */
const IDLE_REFRESH_MS = 5 * 60_000

/**
 * The desktop app's updates (GET /api/updates), for the human only: an agent is never asked, and the
 * route refuses one. Read again about every second while a check or a download is under way.
 */
export function useUpdates() {
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/me'), staleTime: Infinity })
  return useQuery({
    queryKey: ['updates'],
    queryFn: () => get<UpdatesState>('/api/updates'),
    enabled: me !== undefined && !me.agent,
    refetchInterval: (q) => {
      const s = q.state.data
      if (s?.mode === 'desktop' && UPDATE_IN_PROGRESS.includes(s.status)) return 1000
      return s?.mode === 'checkout' && s.status === 'checking' ? 1000 : IDLE_REFRESH_MS
    },
  })
}

/** The top bar's word that a newer version of the app is there, to its Updates section. */
export function UpdateBadge() {
  const { t } = useTranslation()
  const { data } = useUpdates()
  // Read after mount: the update can be found before React has hydrated the top bar.
  const hydrated = useHydrated()
  if (!hydrated || !updateOffered(data)) return null
  return (
    <Tip content={t('updates.badgeTip', { version: data.newest.version, installed: data.installed })}>
      <Link to="/settings" hash="updates" className="shrink-0" aria-label={t('updates.badgeAria')}>
        <Badge data-bar-badge="" variant="secondary">
          {t('updates.badge')}
        </Badge>
      </Link>
    </Tip>
  )
}

/**
 * The Updates section of Settings: under the desktop app its updater; on any other board what its own
 * release check found, and how that board is updated.
 */
export function Updates() {
  const { t } = useTranslation()
  const { data } = useUpdates()
  if (!data) return null
  // How an update is done, for later: once a board in a checkout has one to do, the section says it in full below.
  const about =
    data.mode === 'checkout'
      ? !data.newest && (
          <>
            {/* Why it does not check is for whoever set it up. */}
            {data.status === 'off' && (
              <span className="mb-1 block">
                <Trans i18nKey="updates.checkOffWhy" components={{ code: <code /> }} />
              </span>
            )}
            <Trans i18nKey="updates.server" components={{ code: <code /> }} />
          </>
        )
      : data.status !== 'unsupported' && data.canInstall && t('updates.note')
  return (
    <section id="updates" className="scroll-mt-16 space-y-3" aria-labelledby="updates-title">
      <div className="flex items-center gap-1">
        <h2 id="updates-title" className={SECTION_TITLE}>
          {t('updates.title')}
        </h2>
        {about && <InfoTip label={t('infoTip.about', { name: t('updates.title') })} text={about} />}
      </div>
      {data.mode === 'checkout' ? (
        <CheckoutUpdatesSection state={data} />
      ) : (
        <DesktopUpdatesSection state={data} />
      )}
    </section>
  )
}

/** A board outside the app: what its release check found, Check now, and how to update it by hand. */
function CheckoutUpdatesSection({ state }: { state: CheckoutUpdates }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const check = useMutation({
    mutationFn: () => post<UpdatesState>('/api/updates/check'),
    onSuccess: (s) => qc.setQueryData(['updates'], s),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const off = state.status === 'off'
  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">{t('updates.installed')}</dt>
        <dd data-testid="updates-installed">{t('updates.installedValue', { version: state.installed })}</dd>
        {!off && (
          <>
            <dt className="text-muted-foreground">{t('updates.newestRelease')}</dt>
            <dd data-testid="updates-newest" className="flex flex-wrap items-baseline gap-x-2">
              <span>{newestText(state)}</span>
              {state.newest && (
                <a
                  href={state.newest.link}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs underline underline-offset-2"
                >
                  {t('updates.releasePage')}
                </a>
              )}
            </dd>
          </>
        )}
      </dl>
      {off ? (
        <p className="text-muted-foreground">{t('updates.checkOff')}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => check.mutate()}
            disabled={state.status === 'checking' || check.isPending}
          >
            {state.status === 'checking' ? t('updates.checking') : t('updates.checkNow')}
          </Button>
        </div>
      )}
      {state.error && (
        <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
          {state.error}
        </p>
      )}
      {state.newest && (
        <p>
          <Trans i18nKey="updates.server" components={{ code: <code /> }} />
        </p>
      )}
    </div>
  )
}

function DesktopUpdatesSection({ state }: { state: DesktopUpdates }) {
  const { t } = useTranslation()
  const once = useRepeatGuard()
  const qc = useQueryClient()
  const onState = (s: UpdatesState) => qc.setQueryData(['updates'], s)
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const check = useMutation({
    mutationFn: () => post<UpdatesState>('/api/updates/check'),
    onSuccess: onState,
    onError,
  })
  const install = useMutation({
    mutationFn: () => post<UpdatesState>('/api/updates/install'),
    onSuccess: onState,
    onError,
  })
  const settings = useMutation({
    mutationFn: (p: Partial<UpdateSettings>) => patch<UpdatesState>('/api/updates/settings', p),
    onSuccess: onState,
    onError,
  })
  const busy = UPDATE_IN_PROGRESS.includes(state.status)
  // Not from a run from source: nothing to check against (the app is not packaged).
  const unsupported = state.status === 'unsupported'
  const offered = updateOffered(state) && ['available', 'error', 'manual'].includes(state.status)
  // A copy that cannot install itself (unpacked, or in a folder it cannot write to) offers its download.
  const byHand = !unsupported && !state.canInstall

  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">{t('updates.installed')}</dt>
        <dd data-testid="updates-installed">{t('updates.installedValue', { version: state.installed })}</dd>
        <dt className="text-muted-foreground">{t('updates.newestRelease')}</dt>
        <dd data-testid="updates-newest">{newestText(state)}</dd>
      </dl>
      {/* A copy that cannot install keeps this paragraph's space in every state (the buttons do not move when a
          release is found), at the height of the longest translation at 390 px; it says why only when one is offered. */}
      {byHand && <p className="min-h-20 text-muted-foreground">{offered ? t('updates.byHand') : null}</p>}
      {unsupported ? (
        <p className="text-muted-foreground">{t('updates.unsupported')}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => check.mutate()}
            disabled={busy || check.isPending}
          >
            {state.status === 'checking' ? t('updates.checking') : t('updates.checkNow')}
          </Button>
          {offered && !byHand && (
            <Button
              size="sm"
              onClick={() => {
                // An explicit choice, as the card's Install now is: it replaces a Skip of this release, before the install.
                if (state.newest) rememberUpdateInstalled(state.newest.version)
                install.mutate()
              }}
              disabled={install.isPending}
            >
              {t('updates.install')}
            </Button>
          )}
          {offered && byHand && state.newest && (
            <a
              href={state.newest.download}
              target="_blank"
              rel="noreferrer"
              // A repeat within a second (a double click, or Enter pressed again) would open a second window.
              onClick={once()}
              className={cn(buttonVariants({ size: 'sm' }))}
            >
              {t('updates.download')}
            </a>
          )}
        </div>
      )}
      {state.status === 'downloading' && (
        <Progress value={state.progress?.percent ?? 0} aria-label={t('updates.downloadAria')}>
          <span className="text-muted-foreground">
            {t('updates.downloading', {
              version: state.newest?.version,
              percent: state.progress?.percent ?? 0,
            })}
          </span>
        </Progress>
      )}
      {state.status === 'installing' && (
        <p role="status">{t('updates.installing', { version: state.newest?.version })}</p>
      )}
      {state.status === 'error' && state.checkFailed && (
        <p data-testid="updates-check-failed" className="text-muted-foreground">
          {t('updates.checkFailed')}{' '}
          <a href={RELEASES_PAGE} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {t('updates.releasePage')}
          </a>
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
          {state.error}
        </p>
      )}
      {state.manual && <ManualCommand command={state.manual.command} />}
      {/* One height in every state: a check that finds nothing newer takes the notes away, and the section must
          not jump when it answers. With no notes to show, the box says so. */}
      {!unsupported && (
        <div className="flex h-32 flex-col gap-1">
          {updateOffered(state) && (
            <h3 className="text-xs font-medium text-muted-foreground">
              {t('updates.whatsNew', { version: state.newest.version })}
            </h3>
          )}
          <div
            data-testid="updates-notes"
            className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/30 p-3 text-xs [overflow-wrap:anywhere]"
          >
            {updateOffered(state) && state.newest.notesMarkdown ? (
              <Markdown>{state.newest.notesMarkdown}</Markdown>
            ) : (
              <span className="whitespace-pre-wrap">
                {(updateOffered(state) && state.newest.notes) || t('updates.noNotes')}
              </span>
            )}
          </div>
        </div>
      )}
      <SkippedUpdate />
      {!unsupported && (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <Switch
              id="updates-auto-check"
              checked={state.settings.autoCheck}
              onCheckedChange={(autoCheck) => settings.mutate({ autoCheck })}
              disabled={settings.isPending}
            />
            <Label htmlFor="updates-auto-check">{t('updates.autoCheck')}</Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="updates-prereleases"
              checked={state.settings.prereleases}
              onCheckedChange={(prereleases) => settings.mutate({ prereleases })}
              disabled={settings.isPending}
            />
            <Label htmlFor="updates-prereleases">{t('updates.prereleases')}</Label>
          </div>
        </div>
      )}
    </div>
  )
}

function newestText(state: UpdatesState) {
  if (state.newest) return shared.t('updates.installedValue', { version: state.newest.version })
  if (state.status === 'checking') return shared.t('updates.checking')
  if (!state.checkedAt) return shared.t('updates.notChecked')
  if (state.status === 'none') return shared.t('updates.none', { when: ago(state.checkedAt) })
  return shared.t('updates.unknown', { when: ago(state.checkedAt) })
}

/**
 * The release this browser skipped, with the way back: Undo forgets it, so the update card may announce
 * it again. Per browser (it is not on the server), and only under the app, which has the card.
 */
function SkippedUpdate() {
  const { t } = useTranslation()
  const [skipped, setSkipped] = useState<string | null>(null)
  useEffect(() => {
    const read = () => setSkipped(recallUpdateMemory().skippedVersion)
    read()
    return subscribeUpdateMemory(read)
  }, [])
  if (!skipped) return null
  return (
    <div data-testid="updates-skipped" className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground">{t('updates.skipped', { version: skipped })}</span>
      <Button size="sm" variant="outline" onClick={() => forgetUpdateMemory()}>
        {t('updates.undo')}
      </Button>
    </div>
  )
}

/** The command that installs the downloaded package, for when polkit could not. */
function ManualCommand({ command }: { command: string }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1">
      <p>{t('updates.manual')}</p>
      <div className="flex items-start gap-2">
        <code
          data-testid="updates-command"
          className="min-w-0 flex-1 rounded-md border bg-muted/30 px-2 py-1.5 font-mono text-xs [overflow-wrap:anywhere]"
        >
          {command}
        </code>
        <Tip content={t('updates.copyCommand')}>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('updates.copyCommand')}
            onClick={() =>
              navigator.clipboard.writeText(command).then(
                () => toast.success(t('connect.copied')),
                () => toast.error(t('connect.couldNotCopy')),
              )
            }
          >
            <Copy />
          </Button>
        </Tip>
      </div>
    </div>
  )
}

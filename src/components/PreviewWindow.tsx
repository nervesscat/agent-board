import { useQuery } from '@tanstack/react-query'
import {
  Check,
  Copy,
  ExternalLink,
  Laptop,
  Loader2,
  Maximize,
  Maximize2,
  Minimize2,
  Monitor,
  RotateCw,
  Smartphone,
  Tablet,
  X,
  type LucideIcon,
} from 'lucide-react'
import { type CSSProperties, createElement, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { Button, buttonVariants } from '#/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Tip } from '#/components/ui/tooltip'
import { get, type RunState, type WorkspacePreview } from '#/lib/api'
import { useChosenInSight } from '#/lib/inSight'
import { inDesktopApp } from '#/lib/machine'
import { useDelayedFlag } from '#/lib/useDelayedFlag'
import { cn } from '#/lib/utils'
import {
  activeTab,
  closeTab,
  DEVICE_SIZES,
  DEVICE_WIDTH,
  deviceSizeOf,
  type DeviceSize,
  fitScale,
  NO_PREVIEW_WINDOW,
  openTab,
  previewHealth,
  previewNotice,
  type PreviewStateLike,
  type PreviewTab,
  type PreviewWindowsState,
  reloadTabs,
  setDeviceSize,
  showTab,
  toggleMaximized,
} from '#/lib/previewWindow'

/**
 * The embedded preview window (src/lib/previewWindow.ts holds its state and link rules): one window
 * over the board's pages, with a tab per preview opened, its title and links in a toolbar, and the
 * preview itself under it — an iframe of its path on the board's own origin in a browser, a real
 * embedded browser view (`<webview>`) in the desktop app. It stays while the human navigates the board,
 * and it never starts or stops the run: the board's answer for the workspace says whether it still runs.
 *
 * It opens from a preview's Open (PreviewActions, a ticket's Runs card, the Previews page); the same
 * preview opened again switches to its tab, another adds one.
 */

let state: PreviewWindowsState = NO_PREVIEW_WINDOW
const listeners = new Set<() => void>()

function set(next: PreviewWindowsState) {
  state = next
  for (const l of listeners) l()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The window's state; it renders nothing until a preview is opened. */
export function usePreviewWindows(): PreviewWindowsState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => NO_PREVIEW_WINDOW,
  )
}

/** Opens a preview in the window, or switches to it when it is already open. */
export function openPreview(tab: PreviewTab) {
  set(openTab(state, tab))
}

const DEVICE_ICON: Record<DeviceSize, LucideIcon> = {
  fit: Maximize,
  phone: Smartphone,
  tablet: Tablet,
  laptop: Laptop,
  desktop: Monitor,
}

/**
 * The screen size the preview is shown at: an icon on the trigger (the chosen size's), and each size
 * with its name and width in the list. The trigger has no text, so it fits a phone's toolbar.
 */
function DeviceSizeSelect({ value, onChange }: { value: DeviceSize; onChange: (size: DeviceSize) => void }) {
  const { t } = useTranslation()
  const labels = Object.fromEntries(DEVICE_SIZES.map((s) => [s, t(`previewWindow.size.${s}`)]))
  return (
    <Select value={value} onValueChange={(v) => v && onChange(v as DeviceSize)}>
      <Tip content={t('previewWindow.sizeTip', { size: labels[value] })}>
        <SelectTrigger
          size="sm"
          aria-label={t('previewWindow.sizeLabel')}
          data-testid="preview-size"
          className="px-2"
        >
          <SelectValue>
            {(v: DeviceSize) => {
              const Icon = DEVICE_ICON[v]
              return <Icon className="size-4" aria-hidden />
            }}
          </SelectValue>
        </SelectTrigger>
      </Tip>
      <SelectContent align="end">
        {DEVICE_SIZES.map((s) => {
          const Icon = DEVICE_ICON[s]
          const width = DEVICE_WIDTH[s]
          return (
            <SelectItem key={s} value={s} data-testid={`preview-size-${s}`}>
              <Icon className="size-4" aria-hidden />
              <span>{labels[s]}</span>
              {width !== null && (
                <span className="text-muted-foreground tabular-nums">
                  {t('previewWindow.size.width', { width })}
                </span>
              )}
            </SelectItem>
          )
        })}
      </SelectContent>
    </Select>
  )
}

/** The size of an element, kept as it is resized (its content box); zero until it is measured. */
function useBoxSize(element: HTMLElement | null) {
  const [box, setBox] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry!.contentRect
      setBox({ width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return box
}

/** The window, over the board's pages; nothing until a preview is opened. */
export function PreviewWindows() {
  const { t: tr } = useTranslation()
  const windows = usePreviewWindows()
  const tab = activeTab(windows)
  // The desktop app's embedded browser view is made after mount, so the server's page (an iframe) and
  // the first client render agree.
  const [desktop, setDesktop] = useState(false)
  useEffect(() => setDesktop(inDesktopApp()), [])
  // Whether the preview still runs: asked while the window shows it, never to change it. A run's tab
  // asks for that run by id (the workspace's answer is its first preview run, not necessarily this one);
  // a link an agent set asks for the link's own answer.
  const preview = useQuery({
    queryKey: ['preview-window', tab?.workspaceId, tab?.runId],
    queryFn: async (): Promise<PreviewStateLike> => {
      if (tab!.runId !== null) {
        const run = await get<RunState>(`/api/workspaces/${tab!.workspaceId}/runs/${tab!.runId}`)
        return { running: run.status === 'running', managed: run }
      }
      return get<WorkspacePreview>(`/api/workspaces/${tab!.workspaceId}/preview`)
    },
    enabled: !!tab,
    refetchInterval: 5_000,
    retry: false,
  })
  // The spinner for a state that is still unknown shows only when it is slow to arrive.
  const slowPending = useDelayedFlag(!!tab && preview.isPending)
  // The frame whose page has loaded (a reload makes a new key), so a skeleton shows until then.
  const [loadedFrame, setLoadedFrame] = useState('')
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [tab?.key])
  // The frame area, measured so a device-width page can be scaled to fit it.
  const [frameArea, setFrameArea] = useState<HTMLDivElement | null>(null)
  const area = useBoxSize(frameArea)
  // The row of open previews: the one on show is not past its edge.
  const strip = useRef<HTMLDivElement>(null)
  useChosenInSight(strip, tab?.key)

  if (!tab) return null
  const health = previewHealth(tab, preview.data)
  const deviceSize = deviceSizeOf(windows, tab.key)
  const device = DEVICE_WIDTH[deviceSize]
  const scale = device === null ? 1 : fitScale(device, area.width)
  const notice = previewNotice(health, tab, preview.data?.managed?.reason, preview.data?.frameBlocked, tr)
  const blocked = health === 'blocked'
  const link =
    tab.browser ?? (typeof window === 'undefined' ? tab.src : `${window.location.origin}${tab.src}`)
  const loads = windows.loads[tab.key] ?? 0
  const frameKey = `${tab.key}:${loads}`
  const frameTitle = tr('previewWindow.frameTitle', { title: tab.title })

  // A device width: the page at that width, scaled to the area when it is narrower. Fit fills the area.
  const deviceStyle: CSSProperties | undefined =
    device === null
      ? undefined
      : {
          width: device,
          height: area.height > 0 ? area.height / scale : '100%',
          transform: scale < 1 ? `scale(${scale})` : undefined,
          transformOrigin: 'top left',
        }
  const frame = desktop ? (
    // The desktop app's real browser view; PreviewWindows only asks for it once the page runs
    // inside the app (main.mjs turns the tag on for the board's own window).
    createElement('webview', {
      key: frameKey,
      src: tab.src,
      title: frameTitle,
      'data-testid': 'preview-frame',
      className: cn('flex h-full w-full', device !== null && 'shadow-md'),
      style: deviceStyle,
    })
  ) : (
    <iframe
      key={frameKey}
      src={tab.src}
      title={frameTitle}
      data-testid="preview-frame"
      // Same origin as the board and its sign-in (the session cookie is what the proxy checks), and
      // the proxy strips a refusal to be framed. Sandboxed to what a preview needs, when its engine
      // allows.
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      className={cn('h-full w-full border-0 bg-white', device !== null && 'shadow-md')}
      style={deviceStyle}
      onLoad={() => setLoadedFrame(frameKey)}
    />
  )

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      toast.success(tr('previewWindow.copied'))
    } catch {
      toast.error(tr('previewWindow.couldNotCopy'))
    }
  }

  return (
    <section
      aria-label={tr('previewWindow.window')}
      data-testid="preview-window"
      className={cn(
        'motion-arrive fixed z-30 flex flex-col overflow-hidden border bg-background shadow-2xl',
        // A phone: the whole screen, its own close button in the toolbar.
        'inset-0 pb-[env(safe-area-inset-bottom)]',
        windows.maximized
          ? 'sm:inset-2 sm:rounded-lg'
          : 'sm:inset-auto sm:right-4 sm:bottom-4 sm:h-[70vh] sm:w-[min(56rem,calc(100vw-2rem))] sm:rounded-xl',
      )}
    >
      {windows.tabs.length > 1 && (
        <div
          ref={strip}
          role="tablist"
          aria-label={tr('previewWindow.openPreviews')}
          className="flex shrink-0 gap-1 overflow-x-auto border-b px-1.5 pt-1.5"
        >
          {windows.tabs.map((t) => (
            <Tip key={t.key} content={`${t.title} · ${t.subtitle}`}>
              <button
                type="button"
                role="tab"
                aria-selected={t.key === tab.key}
                data-testid="preview-tab"
                onClick={() => set(showTab(state, t.key))}
                onAuxClick={(e) => {
                  if (e.button === 1) set(closeTab(state, t.key))
                }}
                className={cn(
                  'flex max-w-[16rem] shrink-0 items-center gap-1 rounded-t-md px-2 py-1 text-xs whitespace-nowrap',
                  t.key === tab.key
                    ? 'bg-muted font-medium text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60',
                )}
              >
                <span className="truncate">{t.subtitle}</span>
              </button>
            </Tip>
          ))}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-1.5 border-b px-2 py-1.5">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" data-testid="preview-title">
            {tab.title}
          </p>
          {/* Which run it is, when it is called something else than a preview. */}
          {tab.subtitle !== tr('runsSettings.typePreview') && (
            <p className="truncate text-[11px] text-muted-foreground">{tab.subtitle}</p>
          )}
        </div>
        {(health === 'building' || slowPending) && (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
        )}
        <DeviceSizeSelect value={deviceSize} onChange={(size) => set(setDeviceSize(state, tab.key, size))} />
        <Tip content={tr('previewWindow.reloadTip')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr('previewWindow.reload')}
            data-testid="preview-reload"
            onClick={() => set(reloadTabs(state, tab.key))}
          >
            <RotateCw />
          </Button>
        </Tip>
        <Tip content={windows.maximized ? tr('previewWindow.restoreTip') : tr('previewWindow.maximizeTip')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={windows.maximized ? tr('previewWindow.restore') : tr('previewWindow.maximize')}
            data-testid="preview-maximize"
            // A phone already shows it full screen.
            className="hidden sm:inline-flex"
            onClick={() => set(toggleMaximized(state))}
          >
            {windows.maximized ? <Minimize2 /> : <Maximize2 />}
          </Button>
        </Tip>
        <Tip content={tr('previewWindow.closeTip')} hoverOnly>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr('previewWindow.close')}
            data-testid="preview-close"
            onClick={() => set(closeTab(state, tab.key))}
          >
            <X />
          </Button>
        </Tip>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 px-2 py-1.5">
        <input
          readOnly
          aria-label={tr('previewWindow.url')}
          data-testid="preview-url"
          value={link}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-md border bg-muted/40 px-2 py-1 font-mono text-[11px] text-muted-foreground"
        />
        <Tip content={tr('previewWindow.copyTip')}>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label={tr('previewWindow.copy')}
            data-testid="preview-copy"
            onClick={() => void copy()}
          >
            {copied ? <Check /> : <Copy />}
          </Button>
        </Tip>
        {tab.browser && (
          <a
            href={tab.browser}
            target="_blank"
            rel="noreferrer"
            data-testid="preview-open-browser"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border px-2 text-xs font-medium whitespace-nowrap hover:bg-muted"
          >
            <span className="hidden sm:inline">{tr('runsCard.openBrowser')}</span>
            <ExternalLink className="size-3.5" />
          </a>
        )}
      </div>
      <div ref={setFrameArea} className="relative min-h-0 flex-1 bg-muted">
        {notice && !blocked && (
          <p
            role="status"
            data-testid="preview-notice"
            className="absolute inset-x-0 top-0 z-10 border-b bg-amber-500/15 px-3 py-1.5 text-xs text-amber-900 dark:text-amber-200"
          >
            {notice}
          </p>
        )}
        {blocked ? (
          // The preview refuses to be framed (its X-Frame-Options or Content-Security-Policy): no blank
          // pane, its reason and the way out instead.
          <div
            role="status"
            data-testid="preview-notice"
            className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground"
          >
            <p className="max-w-md [overflow-wrap:anywhere]">{notice}</p>
            {tab.browser && (
              <a
                href={tab.browser}
                target="_blank"
                rel="noreferrer"
                data-testid="preview-blocked-open"
                className={buttonVariants({ size: 'sm' })}
              >
                {tr('runsCard.openBrowser')} <ExternalLink />
              </a>
            )}
          </div>
        ) : (
          // Centred; a device width sits at its own width, scaled down to the area when narrower.
          <div className="flex h-full justify-center overflow-hidden" data-testid="preview-canvas">
            <div
              className="relative h-full shrink-0"
              style={{ width: device === null ? '100%' : device * scale }}
            >
              {frame}
            </div>
          </div>
        )}
        {!blocked && !desktop && loadedFrame !== frameKey && (
          <DelayedLoading
            label={tr('loading.preview')}
            className="pointer-events-none absolute inset-0 bg-white p-4"
          >
            <SkeletonText lines={5} />
          </DelayedLoading>
        )}
      </div>
    </section>
  )
}

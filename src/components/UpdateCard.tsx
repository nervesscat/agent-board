import { Tip } from '#/components/ui/tooltip'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { toast } from 'sonner'

import { CrossBoardMark } from '#/components/CrossBoardMark'
import { useUpdates } from '#/components/Updates'
import { Button, buttonVariants } from '#/components/ui/button'
import { errorMessage, get, type Me, post } from '#/lib/api'
import {
  artworkCandidates,
  recallUpdateMemory,
  rememberUpdateInstalled,
  rememberUpdateSeen,
  rememberUpdateSkipped,
  shouldShow,
  type UpdateMemory,
} from '#/lib/updateCard'
import type { UpdatesState } from '#/lib/updates'
import { useHydrated } from '#/lib/useHydrated'
import { REPEAT_MS, useOnceGuard } from '#/lib/useRepeatGuard'
import { cn } from 'cn'

/**
 * Whether the page is dark: the `dark` class src/lib/theme.ts puts on <html>, followed while it is open
 * (the theme can change under the card, and the artwork has a file per theme). Only ever read in the
 * browser: the server's snapshot is light.
 */
function subscribeToDark(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  scheme.addEventListener('change', onChange)
  return () => {
    observer.disconnect()
    scheme.removeEventListener('change', onChange)
  }
}

const darkNow = () => document.documentElement.classList.contains('dark')
const useDark = () => useSyncExternalStore(subscribeToDark, darkNow, () => false)

/**
 * Moves focus to the page's main, the card's hand-off. main is not focusable otherwise (a click on the page's blank
 * content must leave focus on the body), so it takes a tabindex for as long as it holds this focus, and the tabindex
 * goes when main blurs.
 */
function handFocusToPage() {
  const main = document.querySelector('main')
  if (!main) return
  const release = () => {
    main.removeAttribute('tabindex')
    main.removeEventListener('blur', release)
  }
  main.setAttribute('tabindex', '-1')
  main.addEventListener('blur', release)
  main.focus({ preventScroll: true })
  // main could not take focus (not rendered): nothing is left focusable behind it.
  if (document.activeElement !== main) release()
}

/**
 * The release announcement: what a newer version brings, over the board as the desktop app starts, once
 * per release this browser has not seen. It is deliberately not a modal — nothing is focused or trapped,
 * the page behind stays clickable and scrollable, Esc and Close dismiss it. Install is the Settings
 * button's own route; Skip is remembered here and can be undone in Settings, Updates.
 */
export function UpdateCard() {
  const hydrated = useHydrated()
  const qc = useQueryClient()
  const { data: me } = useQuery({
    queryKey: ['me'],
    queryFn: () => get<Me>('/api/me'),
    staleTime: Infinity,
  })
  const { data: updates } = useUpdates()
  const router = useRouter()
  // Read after mount: this browser's memory is not in the server's HTML, and the render must agree with it.
  const [memory, setMemory] = useState<UpdateMemory | null>(null)
  // The release this page has dismissed: seen alone keeps the query data as it is, so the card needs its own.
  const [dismissed, setDismissed] = useState<string | null>(null)
  // The release whose card is held after Install now or Download: the install's answer takes the release out of
  // the state (shouldShow goes false), and the card must stay for the repeats the guard ignores.
  const [held, setHeld] = useState<string | null>(null)
  // The timer of the click that closes the card; cleared on Esc, on a later close, on a change of the release shown and
  // on unmount, so the card is closed once and never sets state after it is gone.
  const pendingClose = useRef<number | undefined>(undefined)
  const dismiss = (version: string) => {
    window.clearTimeout(pendingClose.current)
    setHeld(null)
    setDismissed(version)
  }
  // Skip, Close, Install now and Download leave the card REPEAT_MS after the click: a double click's second click
  // (up to 900 ms on Windows) must still land on the card, where the repeat is ignored. Esc closes at once.
  const closeLater = (version: string) => {
    window.clearTimeout(pendingClose.current)
    pendingClose.current = window.setTimeout(() => dismiss(version), REPEAT_MS)
  }
  const hold = (version: string) => {
    setHeld(version)
    closeLater(version)
  }
  useEffect(() => setMemory(recallUpdateMemory()), [])
  // Settings' Undo clears this browser's memory under a mounted page. On the next move, read it again, so
  // the release is offered without a reload; anything else the memory says keeps what this page decided.
  useEffect(
    () =>
      router.subscribe('onResolved', () => {
        const next = recallUpdateMemory()
        if (next.seenVersion !== null || next.skippedVersion !== null) return
        setMemory(next)
        setDismissed(null)
      }),
    [router],
  )

  const install = useMutation({
    mutationFn: () => post<UpdatesState>('/api/updates/install'),
    onSuccess: (state) => qc.setQueryData(['updates'], state),
    onError: (err) => toast.error(errorMessage(err)),
  })

  const shownVersion = updates?.mode === 'desktop' ? (updates.newest?.version ?? null) : null
  const holding = held !== null && held === shownVersion
  const show =
    hydrated &&
    me !== undefined &&
    !me.agent &&
    memory !== null &&
    (holding || (shouldShow(updates, memory) && dismissed !== shownVersion))

  // The close timer of a held release belongs to that release's card: when a newer one takes its place (or the release
  // goes), the timer is cleared, so it cannot close the card that now shows the newer release. The newer release is not
  // held, so it stays until it is dismissed; its own Install now or Download starts its own hold.
  useEffect(() => () => window.clearTimeout(pendingClose.current), [shownVersion])
  // A held release that is no longer the one shown ends its hold as the hold's end would have: dismissed, so a return of
  // that release later does not open the card again with no timer left to close it.
  useEffect(() => {
    if (held !== null && held !== shownVersion) dismiss(held)
  }, [held, shownVersion])

  // Seen as it is shown (not skipped): a reload, or the app started again, does not announce it twice.
  useEffect(() => {
    if (show && shownVersion) rememberUpdateSeen(shownVersion)
  }, [show, shownVersion])

  if (!show || updates?.mode !== 'desktop' || !updates.newest) return null
  const { version, notes, notesMarkdown, download } = updates.newest
  return (
    <UpdateCardPanel
      // Keyed by the release: each release gets its own latches and its own hold, so a newer release that arrives
      // during the hold of an Install now or Download is not answered by the spent press of the older one.
      key={version}
      version={version}
      notes={notes}
      notesMarkdown={notesMarkdown}
      // A copy that cannot install the release itself offers its file instead (Settings, Updates says why).
      download={updates.canInstall ? null : download}
      // Esc has no second click to wait for: it closes the card at once.
      onClose={() => dismiss(version)}
      onCloseClick={() => closeLater(version)}
      onSkip={() => {
        rememberUpdateSkipped(version)
        closeLater(version)
      }}
      onInstall={() => {
        // The install starts at the first press; the card holds for REPEAT_MS, then closes. The release is seen and
        // not skipped from here on, so a Skip pressed before this one does not stand.
        rememberUpdateInstalled(version)
        install.mutate()
        hold(version)
      }}
      onDownload={() => hold(version)}
    />
  )
}

/** The card itself: artwork, the release's notes, and what can be done about it. */
function UpdateCardPanel({
  version,
  notes,
  notesMarkdown,
  download,
  onClose,
  onCloseClick,
  onSkip,
  onInstall,
  onDownload,
}: {
  version: string
  notes: string
  notesMarkdown: string
  /** The file to download when the app cannot install the release itself; null when it can. */
  download: string | null
  /** Esc: closes the card at once. */
  onClose: () => void
  /** The close button: closes the card after the click. */
  onCloseClick: () => void
  /** Skip: remembers the release and closes the card after the click. */
  onSkip: () => void
  /** Install now: starts the install. Only its first press counts (the guard ignores the repeats). */
  onInstall: () => void
  /** Download: the link opens the file; only its first press counts. */
  onDownload: () => void
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const dark = useDark()
  // One latch per control, for as long as the card is mounted: a control's first press runs its action, and a repeat of
  // that same control is ignored, even one after REPEAT_MS while the card's own close timer still runs. Another
  // control's press (Skip after Install now) is not a repeat, so it runs.
  const closeOnce = useOnceGuard()
  const skipOnce = useOnceGuard()
  const installOnce = useOnceGuard()
  const downloadOnce = useOnceGuard()
  const [broken, setBroken] = useState<string[]>([])
  const artwork = artworkCandidates(version, dark).find((file) => !broken.includes(file))

  // However the card goes (Skip, Close, Esc, the hold's end, a status change that drops the release), it is removed
  // under focus. Focus that was in the card then moves to the page, once, so the next Tab starts there; the cleanup
  // runs before the card leaves the DOM, while the focus is still in it. Focus on the body, or anywhere else, stays.
  const card = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = card.current
    return () => {
      if (element?.contains(document.activeElement)) handFocusToPage()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    // The overlay is transparent to the pointer: the page behind keeps its clicks and its scroll.
    <div className="pointer-events-none fixed inset-0 z-50 flex items-start justify-center px-4 pt-16 pb-4">
      <div
        ref={card}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        data-testid="update-card"
        className="pointer-events-auto flex max-h-[calc(100dvh-5rem)] w-full max-w-lg flex-col overflow-hidden rounded-xl border bg-background text-foreground shadow-xl"
      >
        <div className="relative aspect-video w-full shrink-0 overflow-hidden bg-muted">
          {artwork ? (
            <img
              data-testid="update-card-art"
              src={artwork}
              alt=""
              className="h-full w-full bg-muted object-cover"
              onError={() => setBroken((files) => (files.includes(artwork) ? files : [...files, artwork]))}
            />
          ) : (
            <div
              data-testid="update-card-art-placeholder"
              className="flex h-full w-full flex-col items-center justify-center gap-1 bg-linear-to-br from-muted to-accent text-center"
            >
              <CrossBoardMark className="size-9 text-muted-foreground" />
              <p className="text-sm font-medium">CrossBoard {version}</p>
              <p className="text-xs text-muted-foreground">{t('updates.card.artwork')}</p>
            </div>
          )}
        </div>
        <div className="flex items-start justify-between gap-3 px-4 pt-3">
          <h2 id={titleId} className="text-base leading-snug font-semibold">
            {t('updates.card.available', { version })}
          </h2>
          <Tip content={t('common.close')} hoverOnly>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t('common.close')}
              onClick={closeOnce(onCloseClick)}
            >
              <X />
            </Button>
          </Tip>
        </div>
        {/* The notes are the one part that scrolls: the card itself fits the viewport. */}
        <div data-testid="update-card-notes" className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          {notesMarkdown ? (
            <div className="prose prose-sm dark:prose-invert max-w-none break-words">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
                }}
              >
                {notesMarkdown}
              </ReactMarkdown>
            </div>
          ) : notes ? (
            <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{notes}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
          <Button size="sm" variant="outline" onClick={skipOnce(onSkip)}>
            {t('updates.card.skip')}
          </Button>
          {download ? (
            <a
              href={download}
              target="_blank"
              rel="noreferrer"
              onClick={downloadOnce(onDownload)}
              className={cn(buttonVariants({ size: 'sm' }))}
            >
              {t('updates.card.download')}
            </a>
          ) : (
            <Button size="sm" onClick={installOnce(onInstall)}>
              {t('updates.card.installNow')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

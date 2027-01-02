import { type QueryClient, useQuery } from '@tanstack/react-query'
import {
  HeadContent,
  Link,
  Outlet,
  ScriptOnce,
  Scripts,
  createRootRouteWithContext,
  useRouterState,
} from '@tanstack/react-router'
import type { i18n as I18n } from 'i18next'
import { Menu, Plug, Settings } from 'lucide-react'
import { Fragment, memo, useEffect, useRef, useState } from 'react'
import { I18nextProvider, useTranslation } from 'react-i18next'
import { cn } from 'cn'

import { BackClosesWindows } from '#/components/BackClosesWindows'
import { Breadcrumbs } from '#/components/Breadcrumbs'
import { CrossBoardMark } from '#/components/CrossBoardMark'
import { CommandPalette } from '#/components/CommandPalette'
import { ConnectionNotice } from '#/components/ConnectionNotice'
import { UnsavedGuard } from '#/components/DiscardChanges'
import { Gallery } from '#/components/Gallery'
import { GettingStartedEntry, GettingStartedMenuItem } from '#/components/GettingStarted'
import { HostToolsBanner } from '#/components/HostToolsBanner'
import { NotFound } from '#/components/NotFound'
import { PageOnItsWay } from '#/components/Loading'
import { NotificationCenter } from '#/components/NotificationCenter'
import { PageError } from '#/components/PageError'
import { PageTitle } from '#/components/PageTitle'
import { PreviewWindows } from '#/components/PreviewWindow'
import { ProjectSwitcher } from '#/components/ProjectSwitcher'
import { ReportDueBanner } from '#/components/ReportDueBanner'
import { StrayDrops } from '#/components/StrayDrops'
import { UpdateCard } from '#/components/UpdateCard'
import { UpdateBadge } from '#/components/Updates'
import { Badge } from '#/components/ui/badge'
import { Button, buttonVariants } from '#/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Toaster } from '#/components/ui/sonner'
import { Tip, TooltipProvider } from '#/components/ui/tooltip'
import { useLanguageOf } from '#/i18n/react'
import { LanguageSync } from '#/i18n/LanguageSync'
import { get, type Me } from '#/lib/api'
import { initialBoardLook } from '#/lib/boardLook'
import { KEEP_EARLY, replayEarly } from '#/lib/early'
import { LOOK_BOOT, lookAttributes } from '#/lib/look'
import { focusOnce } from '#/lib/focusOnce'
import { usePageArrive } from '#/lib/motion'
import { KEY_ENTRIES } from '#/lib/reveal'
import { followTheme } from '#/lib/theme'
import { NEW_START } from '#/lib/trail'
import { useHydrated } from '#/lib/useHydrated'
import appCss from '#/styles.css?url'

interface RouterContext {
  queryClient: QueryClient
  /** The language the interface is drawn in: one per request on the server, the browser's one in the browser. */
  i18n: I18n
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      // viewport-fit=cover lets the page paint the phone's safe areas (the status bar behind the notch)
      // itself, instead of leaving Safari to fill them with its own colour; the top bar pads its content
      // by env(safe-area-inset-top) below. The theme-colour tags live in RootDocument: HeadContent keeps
      // one meta per name, and two are needed, one per scheme.
      { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
      { title: 'CrossBoard' },
    ],
    // The stylesheet is not here but in RootDocument, after KEY_ENTRIES. The SVG favicon carries its own
    // ground, so it reads on a light and on a dark tab bar. The PNG is for browsers without SVG icons; its `sizes` lets the
    // others prefer the SVG.
    links: [
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32.png' },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
    ],
  }),
  shellComponent: RootDocument,
  component: App,
  notFoundComponent: () => <NotFound what="page" />,
  // The top bar itself broke: there is nothing around it to stand in.
  errorComponent: (props) => (
    <main className="mx-auto max-w-7xl p-4">
      <PageError {...props} alone />
    </main>
  ),
})

function RootDocument({ children }: { children: React.ReactNode }) {
  // The page's own language, which follows the choice at once (the shell is above the provider).
  const language = useLanguageOf(Route.useRouteContext().i18n)
  // The app has the page: the bar that stood for it since the first paint goes (src/styles.css, first-paint).
  useEffect(() => {
    document.documentElement.setAttribute('data-ready', '')
    replayEarly()
  }, [])
  // The look this board starts in is in the HTML itself: right from the first paint, before any script. What this
  // browser picked replaces it in LOOK_BOOT, so it is read once: a later render must not put the board's back.
  const [look] = useState(initialBoardLook)
  return (
    <html lang={language} data-board-look={look} {...lookAttributes(look)} suppressHydrationWarning>
      <head>
        {/* KEY_ENTRIES before the stylesheet: a script in the head does not run until a stylesheet before
            it has loaded, and it must run as the page opens. A stylesheet from HeadContent would come
            first whatever the order here: it is given a precedence, and React puts those at the top of
            the head. Without one, the link stays where it is written. TanStack Start's own dev stylesheet
            would come first too: vite.config.ts turns it off. */}
        <ScriptOnce>{KEY_ENTRIES}</ScriptOnce>
        <ScriptOnce>{KEEP_EARLY}</ScriptOnce>
        {/* The stored scheme, look and primary colour go on <html> here, before the stylesheet paints: no flash of
            another look or of the light scheme. src/lib/look.ts. */}
        <ScriptOnce>{LOOK_BOOT}</ScriptOnce>
        <link rel="stylesheet" href={appCss} />
        <HeadContent />
      </head>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        {children}
        <Scripts />
      </body>
    </html>
  )
}

/**
 * The board-wide pages, on the right of the top bar. Under `md` they fold into a menu: between `sm` and
 * `md` the lockup, the auth-off badge, the project switcher and the links do not fit on one row.
 * A project's pages, Daily among them, are in its own menu beside the page. Beside the search and the
 * notifications they are icon buttons with a tooltip (`name`); in the menu they keep their words.
 */
const PAGES = [
  { to: '/agents', label: 'shell.connect', name: 'shell.connectAgent', Icon: Plug },
  { to: '/settings', label: 'shell.settings', name: 'shell.settings', Icon: Settings },
] as const

/**
 * How long the pointer rests on an element before its tooltip shows. Once one shows, the next ones open
 * at once while the pointer moves between them.
 */
const TOOLTIP_DELAY = 300

function App() {
  const { i18n } = Route.useRouteContext()
  return (
    <I18nextProvider i18n={i18n}>
      <Board />
    </I18nextProvider>
  )
}

/** Kept as it is while the pages in it change: the route around it is drawn again on every move. */
const Board = memo(function Board() {
  const { t, i18n } = useTranslation()
  useEffect(followTheme, [])
  // The page arrives when the path changes. The pages of a project change inside its own layout, beside
  // the sidebar, which stays where it is: that layout makes them arrive. The path is the one of the page
  // drawn (its match), not of the address, which changes before the new page is there.
  const main = useRef<HTMLElement>(null)
  // Read as the page it is, not as its path: from one ticket to the next, the bar around them is not drawn again.
  const page = useRouterState({
    select: (s) => {
      const pathname = s.matches.at(-1)?.pathname ?? s.location.pathname
      return pathname.startsWith('/projects/') ? '/projects/' : pathname
    },
  })
  usePageArrive(main, page)
  return (
    <TooltipProvider delay={TOOLTIP_DELAY}>
      <LanguageSync />
      <PageTitle />
      <SkipLink />
      {/* Opaque and padded for the phone's safe area: this bar is what paints the strip behind the status
          bar (viewport-fit=cover above), so a translucent bar would let the page's canvas show through. */}
      <header className="sticky top-0 z-20 border-b bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        {/* gap-2 under sm: at 360 px the lockup, the test mode badge, the switcher, the search button
            and the Pages menu fit only with the tighter gap. The page's path takes what the gaps can give. */}
        <nav className="group/bar mx-auto flex h-12 max-w-7xl items-center gap-2 px-4 text-sm max-[359px]:has-[[data-bar-path]]:gap-1 sm:gap-5 sm:has-[[data-bar-path]]:gap-3">
          <Tip content={t('shell.home')}>
            <Link to="/" state={NEW_START} className="flex shrink-0 items-center gap-2">
              <CrossBoardMark className="size-[22px] shrink-0" />
              {/* Below 390 px the wordmark leaves the row (the mark alone links home, its name kept
                  for screen readers): with the switcher, the search button, the notifications and the
                  Pages menu, the row would otherwise push the page wider than the screen at 360 and
                  375 px. With a badge in the row it does so on every phone: the room is the project's
                  name's, which would be cut to nothing. With the page's path in the row, up to lg. */}
              <span className="font-brand text-[17px] leading-none font-bold tracking-(--brand-tracking) whitespace-nowrap max-[389px]:sr-only max-sm:group-has-[[data-bar-badge]]/bar:sr-only max-lg:group-has-[[data-bar-path]]/bar:sr-only">
                CrossBoard
              </span>
            </Link>
          </Tip>
          <AuthOffBadge />
          <UpdateBadge />
          <ProjectSwitcher />
          <CommandPalette />
          <Breadcrumbs />
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-5">
            <GettingStartedEntry />
            <NotificationCenter />
          </div>
          <div className="hidden items-center gap-2 md:flex">
            {PAGES.map((p) => (
              <Tip key={p.to} content={t(p.name)}>
                <Link
                  to={p.to}
                  state={NEW_START}
                  aria-label={t(p.name)}
                  className={cn(
                    buttonVariants({ variant: 'ghost', size: 'icon' }),
                    '[&.active]:bg-muted [&.active]:text-foreground',
                  )}
                >
                  <p.Icon />
                </Link>
              </Tip>
            ))}
          </div>
          <PagesMenu />
        </nav>
        <PageOnItsWay />
      </header>
      <HostToolsBanner />
      <ReportDueBanner />
      {/* Not focusable by click or Tab: the update card gives main a tabindex only while it hands focus here
          when it closes under it (UpdateCard). A click on the page's blank content, sidebar included, leaves
          focus on the body. */}
      <main
        ref={main}
        className="mx-auto w-full max-w-7xl px-4 pt-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
      >
        {/* Remounted when the language changes, so every text, date and number is drawn again in it. */}
        <Fragment key={i18n.language}>
          <Outlet />
        </Fragment>
      </main>
      <UpdateCard />
      <ConnectionNotice />
      <Gallery />
      <PreviewWindows />
      <UnsavedGuard />
      <BackClosesWindows />
      <StrayDrops />
      <Toaster />
    </TooltipProvider>
  )
})

/**
 * The first stop of Tab on every page: over the top bar and the project's menu, some twenty stops, to the page's own
 * heading. It is seen only while it has the focus.
 */
function SkipLink() {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      className="sr-only rounded-lg bg-primary text-sm font-medium text-primary-foreground outline-none focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:px-2.5 focus-visible:py-1.5 focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => {
        const heading = document.querySelector<HTMLElement>('main h1') ?? document.querySelector('main')
        if (heading) focusOnce(heading)
      }}
    >
      {t('shell.skip')}
    </button>
  )
}

/** Outside production sign-in can be off: say so, so no screenshot is ever taken for the live board. */
function AuthOffBadge() {
  const { t } = useTranslation()
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/me'), staleTime: Infinity })
  // Read after mount: /api/me can answer before React has hydrated the top bar.
  const hydrated = useHydrated()
  if (!hydrated || !me?.authOff) return null
  return (
    <Tip content={t('shell.authOffTip', { env: me.boardEnv, actor: me.actor })}>
      {/* On a phone it gives way to the page's path, with its words in the tooltip. */}
      <Badge
        data-bar-badge=""
        variant="destructive"
        className="uppercase max-sm:group-has-[[data-bar-path]]/bar:min-w-8 max-sm:group-has-[[data-bar-path]]/bar:shrink"
      >
        <span className="truncate">{me.boardEnv === 'test' ? t('shell.testMode') : t('shell.authOff')}</span>
      </Badge>
    </Tip>
  )
}

const MENU_ITEM =
  'flex w-full items-center rounded-md px-2 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground [&.active]:bg-muted [&.active]:text-foreground'

/** The same pages behind one button, for screens too narrow to list them, and Getting started's entry. */
function PagesMenu() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip content={t('shell.pages')}>
        <PopoverTrigger
          render={<Button variant="ghost" size="icon" className="md:hidden" />}
          aria-label={t('shell.pages')}
        >
          <Menu />
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" positionMethod="fixed" className="w-52 gap-0 p-1">
        <GettingStartedMenuItem className={MENU_ITEM} onGo={() => setOpen(false)} />
        {PAGES.map((p) => (
          <Link key={p.to} to={p.to} state={NEW_START} onClick={() => setOpen(false)} className={MENU_ITEM}>
            {t(p.label)}
          </Link>
        ))}
      </PopoverContent>
    </Popover>
  )
}

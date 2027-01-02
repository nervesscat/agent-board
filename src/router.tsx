import { notifyManager } from '@tanstack/react-query'
import { createRouter, defaultStringifySearch } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'

import { PageError } from './components/PageError'
import { initialLanguage } from './i18n/initial'
import { createI18n, shared, showLanguage } from './i18n'
import { ApiError, NoAnswerError } from './lib/api'
import { ASK_AGAIN_MS } from './lib/connection'
import { followHistory, scrollPlaceKey } from './lib/reveal'
import { ScopedQueryClient } from './lib/scopedQueryClient'
import { parseSearch } from './lib/searchParams'
import { followTrail } from './lib/trail'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // The server renders each request in its own language with an instance of its own; the browser has one,
  // started in the language the server's page was drawn in, so what it draws first matches that page.
  const language = initialLanguage()
  const i18n = typeof window === 'undefined' ? createI18n(language) : shared
  if (typeof window !== 'undefined' && i18n.language !== language) void showLanguage(i18n, language)
  // A change on its way is on the page before the next event, not a moment after it: a button that sends is off by
  // then, so a second press that comes at once (a worn mouse, a slow machine) does not send the same thing again.
  if (typeof window !== 'undefined') notifyManager.setScheduler(queueMicrotask)
  const queryClient = new ScopedQueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        // A refusal is the answer (a ticket that is gone): only a request that failed is sent again. One that
        // got no answer is sent until it gets one, so a page keeps what it shows, and what is being written
        // on it, while the board starts again (ConnectionNotice says that it does not answer).
        retry: (failures, error) =>
          error instanceof NoAnswerError ||
          (failures < 1 && !(error instanceof ApiError && error.status < 500)),
        retryDelay: (failures) => Math.min(1000 * 2 ** failures, ASK_AGAIN_MS),
        // The board often runs on this same machine, which answers with no network at all.
        networkMode: 'always',
        refetchOnReconnect: true,
      },
      mutations: { networkMode: 'always' },
    },
  })
  const router = createRouter({
    routeTree,
    // The Vite base: '/' here, or a preview's path on the board's origin (vite.config.ts, previewProxy.ts).
    basepath: import.meta.env.BASE_URL,
    context: { queryClient, i18n },
    scrollRestoration: true,
    // An error in a page is caught where the page is: without this it takes the top bar, the menu and the style
    // sheet with it, and leaves the router's own words on a white page.
    defaultErrorComponent: PageError,
    getScrollRestorationKey: scrollPlaceKey,
    // A text value that looks like a number (?tag=1.0) keeps its spelling: see parseSearch.
    parseSearch,
    // Several projects in an address read as they are written: /projects/3,7 and ?project=3,7.
    pathParamsAllowedCharacters: [','],
    stringifySearch: (search) =>
      defaultStringifySearch(search).replace(/([?&]project=)([^&]*)/, (_, name: string, value: string) =>
        name.concat(value.replace(/%2C/gi, ',')),
      ),
    // A page brings its own #anchor into view once its data has drawn it (src/lib/reveal.ts). The
    // router's own jump, as soon as the route renders, could land on the previous page's element of
    // the same id while the next one loads.
    defaultHashScrollIntoView: false,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  })
  setupRouterSsrQueryIntegration({ router, queryClient })
  // Now, before the router mounts and follows its history itself: see followHistory.
  followHistory(router)
  followTrail(router)
  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}

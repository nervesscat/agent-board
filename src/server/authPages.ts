import i18next, { type TFunction } from 'i18next'

import { DEFAULT_LANGUAGE, LANGUAGES, languageOfRequest, type Language } from '#/i18n/languages'
import { translationOf } from '#/i18n/locales'
import { MARK_VIEW_BOX, PAGE_MARK_LARGE } from '#/lib/brandMark'
import { LOOK_KEY, PLAIN, SCHEME_KEY, TOY } from '#/lib/look'
// In the page itself: before sign-in no file of the app is served.
import textFont from '@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline'
import buttonFont from '#/themes/toy/fonts/gabarito-latin-wght-normal.woff2?inline'
import titleFont from '#/themes/toy/fonts/gasoek-one-latin-400-normal.woff2?inline'
import { callerOf, onThisMachine, redirectTo } from './auth'
import { boardLook } from './boardLook'
import { config } from './config'
import { LOCAL_RP_ID, localSite, type SignInSite } from './entrance'
import { FORGET, readCookie, sessionCookieName } from './credentials'
import { clearedCookie, getAccount, hasAccount } from './passkeys'
import { lastHuman } from './actors'

/**
 * The sign-in pages: /setup (first boot, on the host), /login and /enroll (a new device, from a one-time
 * link). README: "Signing in".
 *
 * Each is one HTML document with its style and script inline, rendered here before the app: nothing of
 * the app, and under `vite dev` none of Vite's files, is served before sign-in (devEntrance.ts). The
 * script talks WebAuthn with the browser and calls /api/auth/* (authApi.ts).
 *
 * WebAuthn takes no IP address for an RP ID: on this machine the pages live on localhost, so a browser
 * on 127.0.0.1 or [::1] is sent there.
 */

/**
 * The texts, in the request's language (src/i18n/locales, group `signIn`). A plain i18next instance per
 * language, with no React: the page is drawn here, before the app.
 */
const instances = new Map<Language, TFunction>()
function translator(language: Language): TFunction {
  let t = instances.get(language)
  if (!t) {
    const instance = i18next.createInstance()
    void instance.init({
      resources: {
        en: { translation: translationOf('en')! },
        [language]: { translation: translationOf(language)! },
      },
      lng: language,
      fallbackLng: DEFAULT_LANGUAGE,
      supportedLngs: [...LANGUAGES],
      initAsync: false,
      interpolation: { escapeValue: false },
      returnNull: false,
    })
    t = instance.t
    instances.set(language, t)
  }
  return t
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

// `next` is resolved against this stand-in origin: what stays on it is a path of the board's own.
const HERE = 'http://board.invalid'

/**
 * Where to go after signing in: a path on this origin, never another site (`//host`, `/\host`, `/.//host`)
 * as the browser reads it. No control character or whitespace either: a URL parser drops tabs and line breaks
 * (`/<tab>/host` is `//host`), and a Location header cannot carry them. What comes back is the path,
 * query and fragment the URL parser makes of it, percent-encoded, so a header takes it too.
 */
export function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || /[\s\p{Cc}]/u.test(raw)) return '/'
  let url: URL
  try {
    url = new URL(raw, HERE)
  } catch {
    return '/'
  }
  // A path that resolves to `//host` (`/.//host`, `/..//host`) would be another site once in a Location.
  if (url.origin !== HERE || url.pathname.startsWith('//')) return '/'
  return `${url.pathname}${url.search}${url.hash}`
}

/** What the fonts below draw: a letter outside it takes the system's font. */
const LATIN = 'U+0000-00FF, U+0131, U+0152-0153, U+2000-206F'

/**
 * A style's colours in the dark, for the scheme this browser picked for the app (`data-scheme`, set by LOOK_SCRIPT), or
 * the system's when it picked none.
 */
const inTheDark = (within: string, colours: string) => `
[data-scheme='dark']${within} { ${colours} }
@media (prefers-color-scheme: dark) { :root:not([data-scheme])${within} { ${colours} } }`

// The app's own fonts, so the first page of the board looks like the ones after it.
const STYLE = `
@font-face { font-family: 'Geist Variable'; font-weight: 100 900; src: url(${textFont}) format('woff2');
  unicode-range: ${LATIN}; }
:root { color-scheme: light dark; --bg: #fafafa; --fg: #18181b; --muted: #71717a; --card: #fff;
  --border: #e4e4e7; --primary: #18181b; --on-primary: #fafafa; --error: #b91c1c; }
[data-scheme='light'] { color-scheme: light; }
[data-scheme='dark'] { color-scheme: dark; }
${inTheDark(
  '',
  `--bg: #09090b; --fg: #fafafa; --muted: #a1a1aa;
  --card: #18181b; --border: #27272a; --primary: #fafafa; --on-primary: #18181b; --error: #f87171;`,
)}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 16px;
  background: var(--bg); color: var(--fg); font: 15px/1.5 'Geist Variable', system-ui, -apple-system, 'Segoe UI', sans-serif; }
/* Letters these fonts lack: a word would mix two fonts. */
body:is(:lang(vi), :lang(pl), :lang(tr)) { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; }
main { width: 100%; max-width: 380px; background: var(--card); border: 1px solid var(--border);
  border-radius: 12px; padding: 24px; }
h1 { margin: 0 0 4px; font-size: 20px; letter-spacing: -0.02em; }
p { margin: 0 0 16px; color: var(--muted); }
label { display: block; margin: 12px 0 4px; font-size: 13px; font-weight: 500; }
input { width: 100%; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px;
  background: transparent; color: inherit; font: inherit; }
button { width: 100%; margin-top: 16px; padding: 9px 12px; border: 0; border-radius: 8px;
  background: var(--primary); color: var(--on-primary); font: inherit; font-weight: 600; cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
code { font-size: 13px; }
#message { min-height: 1.5em; margin: 12px 0 0; color: var(--error); }
main > img { display: block; margin: 0 0 12px; }
.mark { display: none; }
`

/**
 * The same pages in the toy look (src/themes/toy): the pink table, a card with its wooden side, the logo and a
 * title in Gasoek One, which draws Latin alone (any other script takes the system's font at the same weight, and so
 * do the languages with letters it lacks).
 */
const TOY_STYLE = `
@font-face { font-family: 'Gasoek One'; font-weight: 400 900; src: url(${titleFont}) format('woff2');
  unicode-range: ${LATIN}; }
@font-face { font-family: 'Gabarito Variable'; font-weight: 400 900; src: url(${buttonFont}) format('woff2');
  unicode-range: ${LATIN}; }
[data-toy] { --bg: #f6a6b8; --fg: #0b2b22; --muted: #4f635c; --card: #fff; --border: #c6d1cc;
  --primary: #0b2b22; --on-primary: #fff7f0; --side: #03110d; --error: #c4260d; --ring: #2b4bdb;
  --ply: #ecc995; --ply-dark: #c08d52;
  --mark-board: #0c6f50; --mark-cable: #ffcb3d; --mark-peg: #fff7f0; --mark-shade: #06402e;
  --mark-side: var(--ply); --mark-side-dark: var(--ply-dark); --mark-eye: #fff7f0; --mark-pupil: #0b2b22; }
${inTheDark(
  ' [data-toy]',
  `--bg: #5a2433; --fg: #f1f4f1; --muted: #a3b5ad;
  --card: #17221e; --border: #4a5c54; --primary: #f6a6b8; --on-primary: #0b2b22; --side: #a4596b;
  --error: #ff8b75; --ring: #93a6ff; --ply: #b98f58; --ply-dark: #7d5a33;
  --mark-board: #12805d;`,
)}
[data-toy] main { border: 0; border-radius: 20px; padding: 28px;
  box-shadow: 0 5px 0 var(--ply), 0 10px 0 var(--ply-dark); }
[data-toy] main > img { display: none; }
[data-toy] .mark { display: block; width: 64px; height: 64px; margin: 0 0 16px; }
[data-toy] h1 { margin-bottom: 8px; font-family: 'Gasoek One', system-ui, sans-serif; font-weight: 800;
  font-size: 24px; line-height: 1.2; letter-spacing: 0; }
[data-toy]:is(:lang(vi), :lang(pl), :lang(tr)) h1 { font-family: system-ui, sans-serif; }
[data-toy] input, [data-toy] button { border-radius: 10px; }
[data-toy] button { box-shadow: 0 4px 0 var(--side); font-family: 'Gabarito Variable', 'Geist Variable', system-ui, sans-serif; }
[data-toy]:is(:lang(vi), :lang(pl), :lang(tr)) button { font-family: system-ui, sans-serif; }
[data-toy] button:active:not(:disabled) { translate: 0 3px; box-shadow: 0 1px 0 var(--side); }
[data-toy] :focus-visible { outline: 3px solid var(--ring); outline-offset: 2px; }
`

/**
 * The first thing in the body, before anything is drawn: the look and the light or dark this browser picked for the app
 * are the ones these pages take, too.
 */
const LOOK_SCRIPT = `
try {
  const scheme = localStorage.getItem(${JSON.stringify(SCHEME_KEY)})
  if (scheme === 'light' || scheme === 'dark') document.documentElement.dataset.scheme = scheme
  const look = localStorage.getItem(${JSON.stringify(LOOK_KEY)})
  if (look === ${JSON.stringify(TOY)}) document.body.dataset.toy = ''
  else if (look === ${JSON.stringify(PLAIN)}) delete document.body.dataset.toy
} catch {}
`

// The browser half of each ceremony: options from the board, the passkey prompt, the response back.
const SCRIPT = `
const toBuf = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4))
  return Uint8Array.from(b, (c) => c.charCodeAt(0)).buffer
}
const fromBuf = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
const ids = (list) => (list || []).map((c) => ({ ...c, id: toBuf(c.id) }))
async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body || {}),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(json.error || res.status + ' ' + res.statusText)
  return json
}
const common = (c) => ({
  id: c.id,
  rawId: fromBuf(c.rawId),
  type: c.type,
  authenticatorAttachment: c.authenticatorAttachment || undefined,
  clientExtensionResults: c.getClientExtensionResults(),
})
async function create(o) {
  const publicKey = { ...o, challenge: toBuf(o.challenge), user: { ...o.user, id: toBuf(o.user.id) },
    excludeCredentials: ids(o.excludeCredentials) }
  const c = await navigator.credentials.create({ publicKey })
  return { ...common(c), response: {
    clientDataJSON: fromBuf(c.response.clientDataJSON),
    attestationObject: fromBuf(c.response.attestationObject),
    transports: c.response.getTransports ? c.response.getTransports() : [],
  } }
}
async function get(o) {
  const publicKey = { ...o, challenge: toBuf(o.challenge), allowCredentials: ids(o.allowCredentials) }
  const c = await navigator.credentials.get({ publicKey })
  return { ...common(c), response: {
    clientDataJSON: fromBuf(c.response.clientDataJSON),
    authenticatorData: fromBuf(c.response.authenticatorData),
    signature: fromBuf(c.response.signature),
    userHandle: c.response.userHandle ? fromBuf(c.response.userHandle) : undefined,
  } }
}
const texts = JSON.parse(document.getElementById('texts').textContent)
const form = document.getElementById('form')
const message = document.getElementById('message')
form?.addEventListener('submit', async (event) => {
  event.preventDefault()
  // An empty field is named here, in the page's words, not in the browser's own bubble.
  const empty = [...form.querySelectorAll('input[required]')].find((input) => !input.value.trim())
  if (empty) {
    message.textContent = texts.fillFirst.replace('%s', empty.labels[0].textContent)
    empty.focus()
    return
  }
  const button = form.querySelector('button')
  button.disabled = true
  message.textContent = ''
  try {
    if (!window.PublicKeyCredential) throw new Error(texts.noPasskeys)
    const field = (name) => form.elements.namedItem(name)?.value
    const flow = form.dataset.flow
    if (flow === 'setup') {
      const options = await post('/api/auth/setup/options', { name: field('name') })
      await post('/api/auth/setup/verify', { device: field('device'), response: await create(options) })
    } else if (flow === 'login') {
      const options = await post('/api/auth/login/options')
      await post('/api/auth/login/verify', { response: await get(options) })
    } else {
      const code = form.dataset.code
      const options = await post('/api/auth/enrol/options', { code })
      await post('/api/auth/enrol/verify', { code, device: field('device'), response: await create(options) })
    }
    location.replace(form.dataset.next || '/')
  } catch (err) {
    message.textContent =
      err && err.name === 'NotAllowedError' ? texts.promptClosed
      : (err && err.message) || String(err)
    button.disabled = false
    // A button that was off has lost the focus: Enter tries again.
    button.focus()
  }
})
`

/** JSON that sits safely inside a <script> element: no `<` (so no `</script>` or `<!--`) and no line separators. */
const jsonForScript = (value: unknown) =>
  JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')

function page(language: Language, title: string, body: string, status = 200): Response {
  const t = translator(language)
  const texts = {
    noPasskeys: t('signIn.noPasskeys'),
    promptClosed: t('signIn.promptClosed'),
    fillFirst: t('common.fillFirst', { fields: '%s' }),
  }
  const html = `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escape(title)} · CrossBoard</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>${STYLE}${TOY_STYLE}</style>
</head>
<body${boardLook() === TOY ? ' data-toy' : ''}>
<script>${LOOK_SCRIPT}</script>
<main>
<img src="/favicon.svg" width="36" height="36" alt="">
<svg class="mark" viewBox="${MARK_VIEW_BOX}" aria-hidden="true">${PAGE_MARK_LARGE}</svg>
${body}
</main>
<script type="application/json" id="texts">${jsonForScript(texts)}</script>
<script type="module">${SCRIPT}</script>
</body>
</html>`
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // Never inside another site's frame: a passkey prompt there would be theirs to dress up.
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
    },
  })
}

const hostName = (request: Request) => {
  try {
    return new URL(`http://${request.headers.get('host') ?? ''}`).hostname
  } catch {
    return ''
  }
}

/** On this machine but not on localhost (127.0.0.1, [::1]): the same page on localhost, where passkeys work. */
function onLocalhost(request: Request, site: SignInSite): Response | null {
  if (site.rpId !== LOCAL_RP_ID || hostName(request) === LOCAL_RP_ID) return null
  const url = new URL(request.url)
  return Response.redirect(`${localSite(config.port).origin}${url.pathname}${url.search}`, 302)
}

function setupPage(request: Request, site: SignInSite): Response {
  if (hasAccount()) return redirectTo('/login')
  const language = languageOfRequest(request.headers)
  const t = translator(language)
  if (!onThisMachine(request) || site.rpId !== LOCAL_RP_ID)
    return page(
      language,
      t('signIn.finishTitle'),
      `<h1>${escape(t('signIn.finishTitle'))}</h1>
<p>${t('signIn.finishBody', { url: `<code>${escape(localSite(config.port).origin)}/setup</code>` })}</p>`,
    )
  const elsewhere = onLocalhost(request, site)
  if (elsewhere) return elsewhere
  return page(
    language,
    t('signIn.setupTitle'),
    `<h1>${escape(t('signIn.setupHeading'))}</h1>
<p>${escape(t('signIn.setupIntro'))}</p>
<p>${escape(t('signIn.passkeyHelp'))}</p>
<form id="form" novalidate data-flow="setup" data-next="/">
<label for="name">${escape(t('signIn.nameLabel'))}</label>
<input id="name" name="name" required maxlength="80" value="${escape(lastHuman() ?? '')}" autocomplete="off" autofocus>
<label for="device">${escape(t('signIn.deviceLabel'))}</label>
<input id="device" name="device" required maxlength="60" value="${escape(t('signIn.deviceDefault'))}" autocomplete="off">
<button type="submit">${escape(t('signIn.createPasskey'))}</button>
<p id="message" role="alert"></p>
</form>`,
  )
}

async function loginPage(request: Request, site: SignInSite): Promise<Response> {
  if (!hasAccount()) return redirectTo('/setup')
  const next = safeNext(new URL(request.url).searchParams.get('next'))
  if (await callerOf(request, undefined, site)) return redirectTo(next)
  const elsewhere = onLocalhost(request, site)
  if (elsewhere) return elsewhere
  const language = languageOfRequest(request.headers)
  const t = translator(language)
  const res = page(
    language,
    t('signIn.loginTitle'),
    `<h1>${escape(t('signIn.loginHeading'))}</h1>
<p>${t('signIn.loginWelcome', { name: escape(getAccount()!.name) })}</p>
<form id="form" data-flow="login" data-next="${escape(next)}">
<button type="submit" autofocus>${escape(t('signIn.loginButton'))}</button>
<p id="message" role="alert"></p>
</form>`,
  )
  // A session that ended elsewhere (from another device, or in time) leaves its cookie here, and with it what
  // this browser kept: both go, once.
  if (readCookie(request.headers.get('cookie'), sessionCookieName(config.port)) !== null) {
    res.headers.append('set-cookie', clearedCookie(site, config.port))
    for (const [name, value] of Object.entries(FORGET)) res.headers.set(name, value)
  }
  return res
}

function enrollPage(request: Request, site: SignInSite): Response {
  if (!hasAccount()) return redirectTo('/setup')
  const elsewhere = onLocalhost(request, site)
  if (elsewhere) return elsewhere
  const code = new URL(request.url).searchParams.get('code')
  const language = languageOfRequest(request.headers)
  const t = translator(language)
  if (!code)
    return page(
      language,
      t('signIn.enrollTitle'),
      `<h1>${escape(t('signIn.enrollNeedsLinkHeading'))}</h1>
<p>${escape(t('signIn.enrollNeedsLink'))}</p>`,
    )
  return page(
    language,
    t('signIn.enrollTitle'),
    `<h1>${escape(t('signIn.enrollHeading'))}</h1>
<p>${t('signIn.enrollIntro', { name: escape(getAccount()!.name) })}</p>
<p>${escape(t('signIn.passkeyHelp'))}</p>
<form id="form" novalidate data-flow="enrol" data-code="${escape(code)}" data-next="/">
<label for="device">${escape(t('signIn.deviceLabel'))}</label>
<input id="device" name="device" required maxlength="60" placeholder="${escape(t('signIn.devicePlaceholder'))}" autocomplete="off" autofocus>
<button type="submit">${escape(t('signIn.createPasskey'))}</button>
<p id="message" role="alert"></p>
</form>`,
  )
}

/** The sign-in page at `pathname` (one of entrance.ts SIGN_IN_PAGES) on `site`'s origin. */
export async function signInPage(request: Request, pathname: string, site: SignInSite): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return Response.json({ error: 'method not allowed' }, { status: 405 })
  if (pathname === '/setup') return setupPage(request, site)
  if (pathname === '/login') return loginPage(request, site)
  return enrollPage(request, site)
}

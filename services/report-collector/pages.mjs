// The collector's page: plain HTML, no script, no framework. Light and dark follow the system (prefers-color-scheme),
// and it reads at 390 px wide. Every value a report carries is escaped before it is written.

/** @param {unknown} value */
export const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

const STYLE = `
:root { color-scheme: light dark; --bg: #fbfbfa; --fg: #1d1d1b; --muted: #5f5f5a; --line: #d9d9d4; --card: #ffffff; --accent: #2b5ea7; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #161615; --fg: #ececE8; --muted: #a9a9a2; --line: #3a3a37; --card: #1f1f1d; --accent: #8fb4ec; }
}
* { box-sizing: border-box; }
body { margin: 0; padding: 16px; font: 15px/1.45 system-ui, sans-serif; background: var(--bg); color: var(--fg); }
main { max-width: 52rem; margin: 0 auto; }
h1 { font-size: 1.25rem; margin: 0 0 12px; overflow-wrap: anywhere; }
a { color: var(--accent); }
.card { display: block; background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px; margin: 8px 0; color: inherit; text-decoration: none; overflow-wrap: anywhere; }
.card:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.meta { color: var(--muted); font-size: 13px; margin-top: 4px; overflow-wrap: anywhere; }
pre { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; }
input[type=password] { width: 100%; max-width: 24rem; font: inherit; padding: 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--card); color: var(--fg); }
button { font: inherit; padding: 10px 16px; min-height: 44px; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: var(--bg); cursor: pointer; }
.error { color: #b3261e; }
@media (prefers-color-scheme: dark) { .error { color: #f2b8b5; } }
.top { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.empty { color: var(--muted); }
`

/** @param {string} title @param {string} body */
const shell = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`

/** @param {{ failed?: boolean }} opts */
export function loginPage({ failed = false }) {
  return shell(
    'Bug and crash reports',
    `<h1>Bug and crash reports</h1>
<form method="post" action="/login">
<label for="token">Page token</label><br>
<input id="token" name="token" type="password" autocomplete="current-password" required>
<p><button type="submit">Open the reports</button></p>
</form>
${failed ? '<p class="error" role="alert">That token is not right.</p>' : ''}`,
  )
}

const when = (iso) =>
  esc(
    iso
      .replace('T', ' ')
      .replace(/\.\d+Z$/, ' UTC')
      .replace(/Z$/, ' UTC'),
  )

/**
 * @param {{ id: string, kind: string, title: string, count: number, firstSeen: string, lastSeen: string, versions: string[], announced: boolean }[]} groups
 * the groups shown, newest first
 * @param {number} total every group the store keeps; the page says how many of them it leaves out
 */
export function listPage(groups, total = groups.length) {
  const left = total - groups.length
  const note =
    left > 0
      ? `<p class="meta">Showing ${groups.length.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} groups, the most recently seen. ${left.toLocaleString('en-US')} not shown.</p>`
      : ''
  const rows = groups.length
    ? groups
        .map(
          (g) => `<a class="card" href="/reports/${esc(g.id)}">
<strong>${esc(g.title)}</strong>
<div class="meta">${esc(g.kind)} · ${g.count} ${g.count === 1 ? 'report' : 'reports'} · last ${when(g.lastSeen)}</div>
<div class="meta">first ${when(g.firstSeen)} · versions ${esc(g.versions.join(', '))}${g.announced ? ' · on the board' : ''}</div>
</a>`,
        )
        .join('\n')
    : '<p class="empty">No reports yet.</p>'
  return shell(
    'Bug and crash reports',
    `<div class="top"><h1>Bug and crash reports</h1>
<form method="post" action="/logout"><button type="submit">Sign out</button></form></div>
${note}${rows}`,
  )
}

/** @param {{ id: string, title: string, kind: string, count: number, firstSeen: string, lastSeen: string, versions: string[], announced: boolean, sample: Record<string, unknown> }} group */
export function detailPage(group) {
  const s = group.sample
  const facts = [
    ['Kind', group.kind],
    ['Reports', String(group.count)],
    ['First seen', group.firstSeen],
    ['Last seen', group.lastSeen],
    ['Versions', group.versions.join(', ')],
    ['OS', s.os],
    ['glibc', s.glibc ?? 'none'],
    ['Mode', s.mode],
    ['On the board', group.announced ? 'yes' : 'not yet'],
  ]
  return shell(
    group.title,
    `<p><a href="/reports">All reports</a></p>
<h1>${esc(group.title)}</h1>
<ul class="meta" style="list-style:none;padding:0">${facts.map(([k, v]) => `<li>${esc(k)}: ${esc(v)}</li>`).join('')}</ul>
<h2 style="font-size:1rem">A sample report</h2>
<pre>${esc(JSON.stringify(s, null, 2))}</pre>`,
  )
}

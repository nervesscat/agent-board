Start the preview of this head here: it is the one build of this head for the preview, and it keeps
running. When the gate already started it for this head ({{if review}}the early look, after the first gate
and before round 1{{else}}the gate's browser probe{{end}}: the gate step says when), it runs: reuse it and
the browser script the early look prepared, take only the screenshots still missing and build nothing. {{if roundIntent}}When a review round's end-of-round intent check already started it for this head (the review
step's text says when it does), it runs: reuse it and the ready browser script `WORKDIR/intent-drive.mjs`
prepared for that check, take only the screenshots still missing and build nothing; on a UI ticket that
check drives the preview at desktop and phone width, light and dark, and uses the feature once, and without
that drive its verdict is `not checked`, never `matches`, fixed and re-run (not a builder return). {{end}}{{if review}}The review's `shots/` folder has the verify phase's screenshots. {{end}}For a UI change you also need
one of the finished thing in that preview at the state the ticket is about. {{if review}}A ticket with no review has no
review folder, so its screenshots come from the preview.{{else}}This workflow runs no review for the ticket, so its
screenshots come from the preview.{{end}} {{if intent}}{{if intentFirst}}The intent check ran before this preview was made, so it is not given this preview. On a UI ticket the ticket agent first starts the review app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs` (opens that URL, drives desktop and phone width, light and dark, uses the feature once, saves screenshots under `WORKDIR/intent-shots/`), and hands the check that URL, the script and its screenshots, keeping the app running for the check and stopping it by PID afterwards (the intent step says how); the check drives it at desktop and phone width, light and dark, and uses the feature once, and without that drive the verdict is `not checked`, never `matches`, fixed and re-run (not a builder return). This preview step then starts the real preview later as usual. {{else}}The intent check is given this preview, these
screenshots, the browser script and the diff. For a UI change, reuse the ready browser script the gate's
early look prepared for this head, or prepare it when none did (`WORKDIR/intent-drive.mjs`; Playwright is
already a repo dev dependency): it opens the preview URL, drives
desktop and phone width in light and dark (1440×900 and 390×844), uses the feature once and saves a
screenshot of each view under `WORKDIR/intent-shots/`. Hand the check the preview URL, the script path and
the screenshots with the result; a UI check without them is `not checked`, never `matches`. {{end}}{{end}}With `BROWSER=no` and a UI change, your always-on `needs-browser` rule applies: you cannot take
these screenshots, so stop as it says.

The preview comes before the move to review, never after it: start it first whenever the project has a
preview setup and the change can be previewed; when it cannot (no preview setup, or nothing to try), the
hand-off says why.

The preview, from at most one build of this head for the preview, reused wherever it is needed and not
built again; build only when none runs for this head (a new commit since changes the head). Prefer the
board's own preview run: `start_run` it (or `start_preview` on the workspace), wait for `running` (on
`failed`, read its log tail and fix). Its build is the preview's one build for this head, it carries the
preview base the board serves under, it lives on after your session, and the board stops it when the PR is
merged. When the artifact was built for the base the preview is served under — a repo with no proxied
preview base (`/p/<workspaceId>/<runId>/`), where an artifact built for `/` is also served at `/` — make
the run serve it instead of building: `update_run` its build command for this start to one that only
checks the artifact (`test -d .output-e2e`, or `true`) and its start command to
`node .output-e2e/server/index.mjs` with the repo's preview environment (a free loopback port from
`PORTS` as `PORT` and `NITRO_PORT`, `HOST=127.0.0.1`, `DATA_DIR` a copy of the data (never the live one),
`BOARD_ENV=development`, `AUTH=off`, `STORAGE=local`, `BOARD_URL=http://127.0.0.1:<port>`), then
`start_run` it and wait for `running`; once it runs, put back the run's original build and start
commands — the running process keeps serving the artifact. A checkout served under the board's preview
base (the board's own case) builds its own: the artifact is built for `/`, so its assets and client routes
would not match that link. Either way, never build the head twice for the preview{{if review}}; the gate's artifact is
the review's build, not the preview's, so a commit is built twice overall where the preview must build{{end}}.

A repo with no preview run the board can start: start it from the artifact by hand in the worktree with
the repo's preview environment (a free loopback port from `PORTS` as `PORT` and `NITRO_PORT`,
`HOST=127.0.0.1`, `DATA_DIR` a copy of the data (never the live one), `BOARD_ENV=development`,
`AUTH=off`, `STORAGE=local`, `BOARD_URL=http://127.0.0.1:<port>`), `node .output-e2e/server/index.mjs`,
and `set_preview` with the URL it answers on. That preview lives in your session, so it stops when the
session ends, and the human can stop it meanwhile from the project's Previews page — say that in the
summary. In the summary say which of the three ran (the artifact through the board's run, the board's own
build, or a hand start) and how many times this head was built. Keep the preview running while the ticket
is in review; once it is merged or dropped, stop a hand-started process and clear the link
(`set_preview` with `""`), and the board stops its own. When the change cannot be tried (the project has
no preview setup, or the change has nothing to try: docs, a script), say why in the summary instead.

A preview build you start is a heavy run, in a test slot like any other (holder
`#<TICKET> preview <ISO time>`): take the first free one before the start and release it once the
preview runs or has failed. The board ticks Preview once it runs; when the change cannot be tried, remove
the Preview phase instead.

{{if intent}}{{if !intentFirst}}Before the first intent check and before every re-run (after a `does not match` fix round or any new commit) come
back here when no preview runs for the head being handed off: the preview for that head runs (build it only
when none runs for this head) and fresh screenshots of the changed state are taken.{{end}}
When this preview step is turned off for a ticket, it is not run, and on a UI ticket the intent step's
procedure says how the ticket agent starts the app from the worktree and writes `WORKDIR/intent-drive.mjs`
for the check.{{end}}

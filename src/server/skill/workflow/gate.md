The gate's light checks run with no slot; its heavy runs take the repo's first free test slot (**Shared
with the other tickets of this repo**), taken right before and released right after. Nothing holds a slot
while you read the diff{{if review}} or write `depth.md`{{end}}, and a gate that sends the change back releases its slot
first.

Write the test results the last pass returned (each command, its pass and fail counts, the commit) to
`WORKDIR/02-tests.md`{{if review}}, which the review reads{{end}}: after every build and fix pass. None, or for a
commit that is not the head, is a gate return.

From the worktree:

1. Run the project's checks on what the change touches (`git diff --name-only origin/BASE...<branch>`),
   and nothing more: the typecheck of the whole project (it cannot be scoped soundly, no slot); lint and
   the formatter on the changed files only (e.g. `prettier --check <files>`, no slot); the migration
   check (e.g. `pnpm check:migrations`) when the schema or a migration changed (no slot); only the unit
   tests related to the changed files, with `--testTimeout=30000` (e.g.
   `vitest related <files> --run --testTimeout=30000`, `jest --findRelatedTests <files>`, the `pytest`
   files that test them; no slot); only the end-to-end spec files for the pages or flows the change
   touches, with `--workers=1` (e.g. `playwright test <spec files> --workers=1`, one test slot), none
   when it touches neither. Use the project's own commands where it has them. Never the full unit or
   end-to-end suite here{{if ci}}: the CI step has them{{else}}; this workflow runs no CI step for the ticket, so a CI
   result is not required before hand-off{{end}}. A failure goes back to the builder with its output. {{if review}}A gate return uses up no review
   round. {{end}}Each return sends the builder back again, with no card and no cap, until the checks
   pass{{if !review}} (and, for a ticket with no review, until every criterion has evidence, below){{end}}: never a decision
   card, never a stop. A
   failure that also happens on `origin/BASE` is pre-existing: confirm it there, note it, go on.
   The end-to-end run is the gate's one build: hold the slot for it (holder `#<TICKET> gate <ISO time>`),
   release it when the run ends{{if review}}, and when it passes write `WORKDIR/02-build.md` with the head SHA
   (`git -C <worktree> rev-parse HEAD`), the artifact path (`<worktree>/.output-e2e`) and the ISO time, so
   `/feature-review` reuses that artifact instead of building the same commit again. A record whose SHA is
   not the head is stale: the gate runs on the next commit and rewrites it{{end}}. A fix pass reruns the failed
   end-to-end spec file(s), the unit files related to the changed files (`vitest related <changed files>`,
   or the project's equivalent) and the light checks above, never the whole gate.{{if review}} It rewrites
   `WORKDIR/02-build.md` at the new head only when it ran the end-to-end run and so rebuilt
   `.output-e2e`; a fix pass that built nothing deletes the record, and the next review builds once at the
   new head.{{end}}
{{if review}}**Browser probes on a UI change are a gate return if they were not done.** The review's
hunt and verify reports must show browser probes done (`browserProbesDone > 0` and
`browserProbesNotDone` 0, or a valid flag-`no` or unavailable reason); a report that says `browser
probes: not done` goes back without consuming a review round until the browser access is fixed or
the probes are rerun.
{{end}}2. Read the whole diff: `git diff origin/BASE...<branch>`. Then grep the added lines for `.skip(`,
   `.only(`, `xit(`, `xdescribe(`, `test.todo`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`,
   `oxlint-ignore`, `NODE_ENV`, `process.env.CI`, `vi.mock(`, `jest.mock(`, `|| true`,
   `continue-on-error`, and for tests or snapshots the diff deletes or loosens. Each hit breaks the
   contract unless it is plainly legitimate (say why in the hand-off); otherwise it goes back to the
   builder.
{{if review}}3. Pick the review depth for this round (**Review depth**, in your instructions) and add a line
   with it, its measure and the head SHA to `WORKDIR/depth.md`.
{{if preview}}
4. **The early look**, for an early-look ticket (the claim step's item 5): once, after the first gate
   passes and before review round 1 starts. Start the preview of this head now, as the preview step says
   (its one build of this head: the preview step finds it running and reuses it), and take screenshots
   of the changed state.{{if intent}} On a UI ticket also prepare the ready browser script the intent
   check drives, as the preview step describes (`WORKDIR/intent-drive.mjs`: desktop and phone width, light
   and dark, the feature once, `WORKDIR/intent-shots/`), and hand it with the preview URL and the
   screenshots to the intent check (that step says how).{{end}} First answer under every post by the human on the ticket that no agent has
   replied to yet (a reply with the plan: `comment` with `replyTo`), so the early look never stands in
   for an answer. Then post them on Main as a plain post, not a decision card (an open card, even
   with `block: false`, reads as waiting on the human for the whole review): `post_update` with
   `tab: main`, `progress: false` and the screenshots in `files`, whose body opens with
   "Direction OK?", says what changed, gives the preview link and says that a reply under this post
   changes the ask. Do not wait for an answer: the ticket stays in progress and round 1 starts at
   once.{{if intent}}{{if !roundIntent}} The intent step's round-1 run starts with it (that step
   says how).{{end}}{{end}} Before each next round and before the hand-off, read every reply under the
   post: they are the human's words, like a decision answer. A reply that changes the ask is
   handled before that round: it goes to the fix pass's brief as the human's words{{if intent}} and to the intent
   check's brief{{end}}; when round 1 survived and no round follows, it gets a fix pass, the gate and one more
   review round, outside the round budget. A project with no preview setup skips the post, and the
   summary says why.
{{else}}
{{if intent}}
{{if !roundIntent}}
4. **The early look**, for an early-look ticket (the claim step's item 5): once, after the first gate
   passes and before review round 1 starts, start the intent step's round-1 run (that step says how).
   The preview step is turned off, so there is no preview and no direction post. On a UI ticket the ticket
   agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never
   the live data), writes the ready browser script `WORKDIR/intent-drive.mjs`, and hands the check that URL,
   the script and its screenshots, keeping the app running for the check and stopping it by PID afterwards.
{{end}}
{{end}}
{{end}}
{{else}}

**When the workflow has no review for this ticket** (a low ticket, or a review turned off), the change
survives when the gate passed and the builder's evidence covers every criterion: each one shows execution
of the real code (the test or the run its evidence names), or is `UNVERIFIED` only for a reason in
**Escalation** that you could not get past. Run no review. A
criterion without that evidence goes back to the builder as a gate return, again after each return, with no card and no cap, until it has evidence. Only a gate that passed with
that evidence for every criterion may go on.

**A browser probe for a ticket that touches UI** (the claim step's item 5), in this gate, about five
minutes and no more: on the changed pages, hover what reacts to hover, scroll each page to its end, check
that sticky elements (headers, bars, toolbars) stay put and cover nothing, and repeat it all at 390 px
width. Then walk "The check" of the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review bundle, or `GET <board>/api/agent-setup/golden-rules-skill`) on the changed pages:
a line answered no goes back naming its rule (`GR-<n>`), unless the builder's return lists it under
**Rules I bent**. The walk is part of this probe and outside its time box: it takes what its lines take. Run it against {{if preview}}the preview of this head, started here as the preview step says (its one build of
this head, which that step reuses){{else}}the app started from the worktree on a free port from `PORTS` (the preview
step is turned off), stopped by its PID after{{end}}, and keep its screenshots for the summary. What it finds wrong
goes back to the builder as a gate return. A probe script it writes is kept in `WORKDIR/probes/`, and the
gate after a fix pass reruns it.
{{end}}

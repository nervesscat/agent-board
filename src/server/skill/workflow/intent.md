{{if review}}After the last review round passes{{else}}After the gate and the evidence{{end}} and before
every hand-off. It runs again after any human comment that sent the ticket back (a `RETRY` or a re-run
that finds one among the ticket's posts, newest last).
{{if spec}}

**On the plan, once after the spec is complete and before anything is built.**{{if firstSpec}}{{if secondSpec}} When
both specs are written and reconciled into `WORKDIR/01-spec.md` (the second spec step says how), run the
intent check once on the plan.{{else}} When the spec step has returned its `WORKDIR/01-spec.md` (its
readings, acceptance criteria and two-readings points), run the intent check once on the plan.{{end}}{{else}}
When the second spec step has written this ticket's only spec to `WORKDIR/01-spec.md` (its readings,
acceptance criteria and two-readings points), run the intent check once on the plan.{{end}} Brief it with only the human's own words and attachments
(below) and the plan's readings (`WORKDIR/01-spec.md`: its intent, acceptance criteria, Readings I
chose and two-readings points): this is the one exception to the blind rule, and still never the
builder's plan (none exists yet){{if review}}, the review's findings{{end}} or the options an agent put on a
decision card (the human's own answers on cards are part of the human's words). It judges each ask as the spec reads
it: `done as asked` (the spec reads it as the human asked), `done differently (<how>)` (read narrowly,
in an example only, or differently), `not done` (left out) or `cannot judge from the result` (depends
on a later step or the build); lists up to three likely push-backs (narrow readings, each citing the
spec line or reading, no screenshot since nothing is built yet); and returns `matches` or `does not
match`, never `not checked` (nothing is built to drive). `does not match` goes back to {{if firstSpec}}{{if secondSpec}}the spec step and
the reconciliation (re-read the ticket and rewrite `WORKDIR/01-spec.md`; where the human's words plainly
allow two readings with visibly different results, put the decision card, as the spec step does){{else}}the spec step
(re-read the ticket; where the human's words plainly allow two readings with visibly different
results, put the decision card, as the spec step does){{end}}{{else}}the second spec step
(re-read the ticket; where the human's words plainly allow two readings with visibly different results,
put the decision card, as this spec step does){{end}}, then the plan check again, looping until it
says `matches` before the build starts. The plan check never asks the human and never posts a card. Its
likely push-backs may be named to the ticket agent; the final result check's push-backs are the ones
that go in the summary under "Check these first".
{{end}}
{{if review}}
{{if roundIntent}}

For an early-look ticket (the claim step's item 5), round 1's round-end intent check is its early check:
no second run in round 1; on a UI ticket the drive above is required for it too (`not checked` is fixed and
re-run, not a builder return).
{{else}}

For an early-look ticket (the claim step's item 5) it also runs once alongside review round 1: start it as
round 1 starts, on the head the first gate passed, briefed with the human's own words (below) and the diff
at that head{{if preview}}, the preview the gate started for the early look (its URL), the ready browser
script (`WORKDIR/intent-drive.mjs`) and the screenshots the gate took{{end}}.{{if preview}} On a UI early-look
ticket the check drives that preview at desktop and phone width, light and dark, and uses the feature once
like any result run; without that drive the verdict is `not checked`, never `matches`, and you fix the
handoff and rerun this run (not a builder return).{{else}} On a UI early-look ticket the ticket agent starts
the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data),
writes the ready browser script `WORKDIR/intent-drive.mjs`, and hands the check that URL, the script and its
screenshots, keeping the app running for the check and stopping it by PID afterwards; the check drives it at
desktop and phone width, light and dark, and uses the feature once like any result run; without that drive
the verdict is `not checked`, never `matches`, and you fix the handoff and rerun this run (not a builder
return).{{end}} Its `does not match` lines go
to the builder with round 1's findings, in the one fix pass after round 1; when round 1 survived, it is an intent
return as below, with no card and no cap, like any other `does not match`. The run
after the last review round and before the hand-off still runs.
{{end}}
{{end}}

It is the agent this step names (its Agent line: a Team agent of the project, else the built-in `intent`
role, whose agent file is `feature-review-intent`), started with the Agent tool at this step's effort
(its workflow step's effort: `auto` by default in every preset, which follows the ticket's complexity —
low for a low ticket, medium for mid and high, high for max; the human may set another), with that
agent's `instructions`, on the step's `model` (the stronger model: judgment, not building). A pass is posted `as` the agent that ran it
(none for a built-in agent): this step's own run goes as this step's agent{{if roundIntent}}, and the round-end check of a
review that has one is run and posted by the agent the review's `intent` phase line names, not as this step's agent{{end}}. Brief it with only two things
besides them:

- the human's own words and attachments: the ticket's instructions and every post and reply by the human,
  newest last, and the human's own answer on each decision card (the option they picked and their words,
  as the human's own reply), the latest comment that sent the ticket back weighing most, with their
  attachments;
{{if preview}}- the result: the preview link (from the preview step), the ready browser script that drives it
  (`WORKDIR/intent-drive.mjs`, the preview step says what it drives), its screenshots or recordings, and
  the diff at the current head.{{if roundIntent}} A workflow that checks intent at the end of each review round starts the head's
  preview before that check, prepares the ready browser script (`WORKDIR/intent-drive.mjs`) and hands it
  with the preview URL and screenshots; on a UI ticket the check drives that preview at desktop and phone
  width, light and dark, and uses the feature once — without that drive its verdict is `not checked`, never
  `matches`, and you fix the handoff and rerun (not a builder return); the preview step then reuses it.{{end}}
{{else}}{{if review}}- the result: the diff at the current head and the screenshots the review took (its `shots/`, the verify phase), when there are any
  (this workflow runs no preview step for this ticket, so there is no preview link; the screenshots of a UI change come from the review's own run; on a UI ticket the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs` as the procedure below describes, and hands the check that URL, the script and the screenshots, keeping the app running for the check and stopping it by PID afterwards; an env phase that runs may leave a base URL and the script, but the ticket agent provides them when it did not).
{{else}}- the result: the diff at the current head and any screenshots the builder took (this workflow runs no preview and no review
  for the ticket, so there is no preview link; on a UI ticket the ticket agent starts the running app from the worktree on a free port from `PORTS` with a copy of the data (never the live data), writes the ready browser script `WORKDIR/intent-drive.mjs` as the procedure below describes, and hands the check that URL, the script and the screenshots, keeping the app running for the check and stopping it by PID afterwards; a UI check without that drive is `not checked`, never `matches`: fix the handoff and run it again, not a builder return).
{{end}}
{{end}}

{{if preview}}For a ticket that touches UI (a page, a component, a form, a flow, a message, anything a browser
renders) the check MUST drive the running result at desktop width and phone width, light and dark, and
use the feature once; a verdict without that drive is `not checked`, never `matches`. Give it the preview
URL (or the app URL the ticket agent started) and the ready browser script (`WORKDIR/intent-drive.mjs`).
Never accept `matches` without the drive on a UI ticket: `not checked` means the handoff was missing or
broken (the URL unreachable, the script missing or broken, a view not driven), so fix the running result
or the script (the preview step, or the ticket agent) and run the check again. It is not a builder return. Non-UI tickets
(docs, scripts, pure server logic with no UI) need no browser drive: read the diff and the evidence.
{{else}}For a ticket that touches UI (a page, a component, a form, a flow, a message, anything a browser
renders) the check MUST drive the running result at desktop width and phone width, light and dark, and
use the feature once; a verdict without that drive is `not checked`, never `matches`. This workflow runs
no preview step for the ticket: the ticket agent starts the running app from the worktree on a free port
from `PORTS` with a copy of the data (never the live data), writes the ready browser script
`WORKDIR/intent-drive.mjs` (the same script the preview step describes: it opens that URL, drives desktop
and phone width and light and dark, uses the feature once and saves a screenshot of each view under
`WORKDIR/intent-shots/`), and hands the check that URL, the script and the screenshots, keeping the app
running for the check and stopping it by PID afterwards. Never accept `matches` without the drive on a UI
ticket: `not checked` means the handoff was missing or broken (the URL unreachable, the script missing or
broken, a view not driven), so fix the app or the script handoff and run the check again. It is not a
builder return. Non-UI tickets (docs, scripts, pure server logic with no UI) need no browser drive: read
the diff and the evidence.
{{end}}

{{if preview}}The intent check always runs against a preview of the head it checks. Before the first intent run and before every
re-run (after a `does not match` fix round or any new commit), see whether a preview runs for the head being
handed off, whatever the preview step's place in the order: when none does (a commit since the preview
was started changed the head), go through the preview step again at that head, so the preview for that
head runs and fresh screenshots of the changed state are taken; brief the check with those, never an older head's.

{{end}}Never give it the builder's plan, the spec{{if review}}, the review's findings{{end}} or the options an agent put on a card:
it must not inherit their reading. It returns one line per thing the human asked (`done as asked`,
`done differently (<how>)`, `not done` or `cannot judge from the result`, with the evidence), up to three
likely push-backs (`narrow reading`, `wrong at first sight` or `manual step in an automatic flow`, each
with its evidence: a screenshot on a UI result run, a file path with its line or excerpt on a non-UI
result run, or the spec line on a plan run; or `none`), and a verdict, `matches`, `does not match` or
`not checked`. Its counts
must add up: `asks = doneAsAsked + doneDifferently + notDone + cannotJudge`. It
never asks the human, builds and edits nothing, and never answers a decision (`answer_decision`); it
writes its run report like every subagent.

- `matches`: go on. Any commit after a `matches` ({{if ci}}a CI fix, {{end}}a rebase or a merge of the base) changes the
  head, so the intent check runs again on the new head before the hand-off stands.
- `not checked`: on a UI ticket the running result was not driven as the rule above asks. Never accept it as a match
  and never hand off or push on it: fix the running-result or browser-script handoff, then run the check
  again. It is not a builder return and asks nothing.
- `does not match`: back to the builder with the intent check's lines as the brief{{if review}} (that fix pass is run and
  posted by the agent the review's `Between rounds` line names), with the round's end time (`Round ended` in that `review.md`), and the reviewed commit (`Commit reviewed` in that `review.md`){{end}}, then your gate, then
  {{if review}}ONE more full review round (the review's phases all run again; a ticket with no review has only the
  gate), then the intent check again. Which budget rule applies depends on the review step's text of this
  workflow: where it says the round-end intent check counts as a round (Thorough and Maximum say so), a
  `does not match` is an ordinary round of the budget and of the ceiling; in every other workflow it is outside the complexity's round budget. Either way the loop repeats until the check says `matches`: each `does not
  match` goes back again{{else}}the intent check again. A `does not match` is not a gate return: it goes back again{{end}}, with no card and no cap, until the check says `matches`. Nothing is asked here.
- A two-readings point the build took (its reading is recorded under **Readings I chose** in the summary, with the other reading) is a reading the human's words allow: a result that matches any reading the human's words allow is `done as asked`, even when the other reading is the one the check would pick, so this check accepts it and never asks.
- On a change that touches UI, the human's words include their standing design rules, the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review bundle, or `GET <board>/api/agent-setup/golden-rules-skill`): give where they are with the human's words. The check notes each rule the result visibly breaks in the part the ticket changed, one line each (`rule: GR-<n>`, with where and what is seen); a rule line is not a `does not match`. You compare its lines with the builder's **Rules I bent**, which you have and the check does not: a rule the builder listed goes into the summary as it is; one it did not list goes back to the builder like a gate return (fix it, or list it with its why), then the gate and this check again on the new head. Nothing is asked.

The check's likely push-backs are what the human may object to first: put them at the top of the summary
under "Check these first" (the summary step says how).

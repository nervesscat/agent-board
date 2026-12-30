A review that is done is not run again. When the stop rule below already ended this ticket's cycle and the last
fixes had their fix check, a `RETRY` or re-queued run starts no further round, unless a person sent the ticket back since: go on with the
next step. Otherwise read the branch's head SHA (`git -C <worktree> rev-parse HEAD`)
and `git -C REPO fetch origin BASE`. Skip the review, on a `RETRY` or re-queued run too, only when all of
these hold: the newest review of that SHA (or of the commit it only merged the base into), in `QUEUE/ledger.jsonl` (its review folder
has the criteria) and on the board (`list_review_results` with `sha`, or the review's posts on the
ticket, which a `short: true` read of the ticket leaves out: read them with `list_comments`, `parentType: ticket`), survived (the rule below). When this run is one of a round's reviews passed an `agent=` name
(a workflow that reviews a round more than once), only the ledger line that names that same
agent counts (its `path` is that run's own folder, and the board result is the one of that run's own
review): another run's line, or one with no agent, is never this run's review, so the first review's line never makes the second unnecessary; an earlier line of `WORKDIR/depth.md` for that SHA shows it ran at
least the depth the gate picked; {{if mergeCheck}}`origin/BASE` is already in that SHA or is the base its merge check used; {{end}}and `RETRY` does
not name that review, its depth or its findings. Then go on with that review.

Otherwise run `/feature-review` through the Skill tool, unattended:
`repo=<REPO> <branch> ticket=<TICKET> round=<n> ports=<PORTS> browser=<BROWSER> effort=<this step's effort>`,
`slots=<SLOTS> build=<WORKDIR/02-build.md> results=<WORKDIR/02-tests.md> repoId=<REPO_ID> queue=<QUEUE>`, `phases=<the phases argument this
workflow gives for the run and the round's shape>` and `agents=<the agents argument it gives for the same run and shape>`, plus `light` when the depth is `light` and `deep` when it is
`deep` (nothing more for `standard`), and `delta` in a delta round (below). With `results=`, it reads the
builder's test results and runs no suite. With `slots=`, its targeted end-to-end tests take a test slot,
so hold no slot while you wait for it. With `build=`, its env phase copies the gate's artifact at the same head instead of building it
again. It reviews the branch's commits in a worktree of its own, posts its phases on the ticket, and
writes `review.md` and `summary.md`. It never asks a question: a reading it had to take goes into its
result as a reading taken under Readings I chose, and the review goes on. `round=<n>` is the review round this run is (1 for the first, then counting
on): its phase agents put it on their spans and run reports, and the
board counts a phase only when it is there. When it returns, however it ended, release any slot folder
under `SLOTS` whose `holder.txt` names this ticket. Then stop, by process id, every server, test board,
dev server or watcher you or your subagents started for the round (the preview is the one that keeps
running): clean up after each round, not only at the hand-off.

**Browser probes are a gate on a UI change.** The hunt and verify reports must show browser probes
done: `browserProbesDone > 0` and `browserProbesNotDone` 0, or a valid flag-`no` or unavailable
reason. A report that says `browser probes: not done` is a gate return: it consumes no review round
and goes back until the browser access is fixed (the env phase's browser kit) or the probes are
rerun.

The change **survives** a round when the survival rule this workflow gives for the review holds. A
surviving round ends the cycle: go on to the next step. A **clean round** also ends the cycle, and it is not a survival: a round that confirms no bug (no reproduced or traced finding), fails no criterion{{if mergeCheck}}, has a merge check of `NO ISSUE`{{end}} and whose only open items are criteria UNVERIFIED for a reason the escalation rules name; its verdict and those criteria go into the summary. Any other round (a reproduced or traced finding, a failed criterion{{if mergeCheck}}, a merge-check failure{{end}}) goes back to the builder, with each finding's patch, then your gate, then the next round, until the stop rule below ends the cycle: its reproduced and traced findings{{if mergeCheck}}, merge-check failures{{end}} and failed criteria are the builder's fix pass. A fix pass never asks: it is run as the builder with the findings, takes any reading it had to take, and records it under Readings I chose; it posts no decision card.

**The stop rule.** The number of rounds this workflow gives is the most the ticket gets, not a quota. Only the ticket's own words, or a person who raises the number on the Workflow page, give more. A round that does not survive ends the cycle when it is:
1. **the last of those rounds**, whatever it found; or
2. **a round whose reproduced findings are all minor** (at least one reproduced finding: a round with only traced findings is not one), with no failed criterion{{if mergeCheck}} and no merge-check failure{{end}}.

**After that round** comes one last fix pass, and no further review round:
- The builder fixes every reproduced finding{{if mergeCheck}}, merge-check failure{{end}} and failed criterion, and each traced one that is small and clearly right. Then your gate runs.
- **The fix check**: one agent checks only those fixes. It is the Team agent `verify`, else the built-in `verify` role, at this step's effort, briefed with the fix pass's diff and, for each fix, the scenario it must end. It runs each scenario on the new head, looks at what the fix itself could break, runs no test suite, and says fixed or not fixed for each. Its hand-off, span and report carry this round's number, so the board counts no new round.
- What it finds not fixed: when the fix is small, the builder fixes it and you check that yourself.
- Whatever is still open goes in the summary under **Open after review**, one plain line each with why it was left. Nobody is asked about it.
{{if moreRounds}}

**Regression, measured.** When two rounds in a row each have half or more of their reproduced findings from the previous fix pass and another round is left, the next fix pass is a **class-level fix** (as "The same class twice" below says), and the summary gives the numbers: for each of the two rounds, its reproduced findings and how many came from the previous fix pass.
{{end}}

**The patches.** Every hunt the plan lists writes one patch per candidate, in the review folder, and never
modifies the worktree; a candidate with no sensible fix says so instead (`none`, with its reason). The round's
`review.md` links each reproduced or traced finding to its patch, and the fix pass's brief carries those
paths, so the builder starts from them instead of working each fix out again. Refute's verdicts do not
change for the patches: a candidate is judged without its fix, and a finding with a patch is still a
finding the survival rule counts. Only the builder applies a patch, and it records what it did with each
one (the fix pass's outcome).

{{if moreRounds}}
**Rounds after the first.** Each round's shape comes from this rule, never from your judgement or a
phase agent's: you may not widen a round, narrow one or skip a phase on your own.
- **Round 1 is always a full round** with every phase the workflow lists. It is the only round with a
  `spec` phase: the spec is written once.
- **A delta round** follows, after round 1, a round whose reproduced findings refute rated all `minor`
  (the Severity column of that round's `04-verdicts.md`), and only such a round: it had at least one
  reproduced finding{{if roundIntent}} and no intent `does not match` sent it back{{end}}. It runs the delta arguments this workflow gives
  (`delta`): verify runs only the fixed findings' criteria, one hunt runs on the fix commits' diff
  only, and refute rates what they raise. A delta round has no depth.
- **A full round** follows every other round that did not survive: one with any `medium` or `major`
  reproduced finding, and one with no reproduced finding at all, whatever sent it back (a traced
  finding, a criterion that is not `PASS (reproduced)`, {{if mergeCheck}}a merge-check failure, {{end}}or the works check). A delta round that
  does not survive only because a criterion that no round has passed was not run by it is followed by a
  full round, not another delta round.{{if roundIntent}} **A round that
  follows an intent `does not match` is always a full round**, whatever the severity of that round's
  findings.{{end}} A full round runs every phase the workflow lists but the spec, with the arguments it gives
  for a full round after the first.
- **The diff.** In every round after the first, `/feature-review` gives each phase agent the fix
  diff as its diff, plus the path of the full branch diff for reference.
- **The depth of a full round after the first** comes from the size of the fix diff, not of the branch:
  measure in the worktree `git diff --numstat $(git merge-tree --write-tree <last reviewed sha> <merge-base of base and commit> | head -1) <commit>` with the same exclusions as the review depth
  (lockfiles and generated files) and take the depth table's first matching row with its thresholds
  (`deep` at 500 lines or 15 files or the class `auth` or `data-model`; `light` at most 50 lines in at
  most 3 files and none of the classes `auth`, `data-model`, `background-job`, `dependency`,
  `config-infra`; else `standard`), the classes from `01-spec.md` when there is one. Write the line to `WORKDIR/depth.md`.
- **The spec of a later round**, when there is one, is round 1's `01-spec.md`, extended by you (no agent edits it): append one
  acceptance criterion per finding the fix pass fixed (what shows it fixed, checked by the next round's
  verify) and apply every decision the human answered on the ticket since. `/feature-review` lists in it,
  under **Not yet passed**, every earlier criterion that no round's verify has recorded `PASS (reproduced)`.
- **The same class twice.** After two consecutive rounds with reproduced findings of the same class (the
  same checklist item the hunt filed them under, or the same root cause refute's verdict names), the next
  fix pass is a **class-level fix**: the builder's brief asks it to narrow the change or redesign the part
  that keeps producing that class, not to patch the one finding again, and the ticket's summary says the
  fix pass was class-level and names the class.
- **What survives a delta round**: the survival rule, with "every acceptance criterion" read as the ones
  its verify ran plus the ones an earlier round's verify recorded `PASS (reproduced)`. A criterion stands only when a
  round actually passed it. One that no round has passed (on the **Not yet passed** list: a `FAIL` whose
  candidate was refuted, an `UNVERIFIED`) and that the delta round's verify did not run means the delta
  round does not survive; the next round is then a full round, which runs every criterion.
{{else}}
**This ticket has one round**, a full one with every phase the workflow lists: you may not widen it, narrow it or skip a phase on your own. If the ticket's own words ask for more, each later round runs the same phases without the spec, on the fix pass's diff.
{{end}}
{{if mergeCheck}}

**The merge check** (`merge`) ends every round, a delta round included. One that is
`UNVERIFIED (git lock on MAIN)` did not judge the change: run the review once more.
{{end}}

**The budget** is the `rounds` this workflow lists for the ticket's complexity. A round is one build or
fix pass, your gate and one review. Round 1 is the first build with its gate and its review{{if moreRounds}}; every later
round is a fix pass, each followed by the gate and a review{{end}}. Max is
for work built from scratch (a whole site or app, a new product or a standalone service), and a feature in
an existing codebase is never max, however difficult. A surviving round ends the cycle at every level. Each criterion a round failed needs the builder's execution evidence (a test that runs the real code, an HTTP call, a browser action), checked at your gate as the gate checks a ticket with no review: a criterion without it is a gate return. The board accepts any review round, past 20 included. The review never asks and never posts a decision card, at any round. The complexity sets the budget at every review depth: a `deep` review earns no extra round, a `light` one loses none. {{if intent}}{{if roundIntent}}A round-end intent check that does not match counts as a round, as this workflow's review text below says.{{else}}An intent return (`does not match`, see the intent step) is no review round: it gets its own fix pass, your gate and the fix check, then the intent check again, until it matches, with no card.{{end}}{{end}}

**Who runs each phase.** Each phase of the round is run by the agent its line names: a Team agent of the
project, briefed by `/feature-review` with that agent's `instructions` (`agents=` gives one name per
`phases=` token, in the same order), or a built-in role the Team has no agent for, briefed as the review
skill briefs a phase with no agent of its own. The names are the human's pick on the Workflow page, never
yours. A phase's span, its run report and its `agentName` carry its role, never the Team agent's name, so the board counts every phase of the round whoever ran
it. The fix pass after a round that did not survive{{if intent}} (and the one after an intent return){{end}} is run and posted `as` the agent the
`Between rounds` line names for it, briefed as the build step briefs the builder, with the round's findings.

**Every phase the round's shape lists runs.** None is skipped because the findings look obvious, the
change looks small or a finding was already reproduced, and each phase posts its result, so a skipped
phase is visible. The board checks it at the hand-off (`missingReviewPhases`: the phases of this
workflow's round that the last round lacks): round 1 needs every phase; a later round every phase but the
spec; a delta round, recorded as one by `/feature-review`, one verify and one hunt per review of the
round.

**The effort** is this step's effort. Pass it as the Agent tool's `effort` on every subagent you start
for the round, and give it to `/feature-review` as `effort=<level>`, so its phase agents run at it. A phase whose
entry names its own effort (env: `low`) keeps it. Each phase runs on the `model` its entry gives, passed as the Agent call's `model`.{{if intent}} The
one exception is the intent agent: it runs at the intent step's effort, `auto` by default in every
preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max,
unless the human set another. The round-end intent phase's entry names no effort of its own, so it runs at that step's effort too.{{end}}

{{if review}}After the last review round passes{{else}}After the gate and the evidence{{end}} and before
every hand-off. It runs again after any human comment that sent the ticket back (a `RETRY` or a re-run
that finds one among the ticket's posts, newest last).
{{if review}}
{{if roundIntent}}

For an early-look ticket (the claim step's item 5), round 1's round-end intent check is its early check:
no second run in round 1.
{{else}}

For an early-look ticket (the claim step's item 5) it also runs once alongside review round 1: start it as
round 1 starts, on the head the first gate passed, briefed with the human's own words (below) and only the
diff at that head{{if preview}} and the screenshots the gate took for the early look{{end}}. Its `does not match` lines go
to the builder with round 1's findings, in the one fix pass after round 1; when round 1 survived, it is an intent
return as below, with no card and no cap, like any other `does not match`. The run
after the last review round and before the hand-off still runs.
{{end}}
{{end}}

It is the agent this step names (its Agent line: a Team agent of the project, else the built-in `intent`
role, whose agent file is `feature-review-intent`), started with the Agent tool at this step's effort
(`low` unless the human set another), with that agent's `instructions`. A pass is posted `as` the agent that ran it
(none for a built-in agent): this step's own run goes as this step's agent{{if roundIntent}}, and the round-end check of a
review that has one is run and posted by the agent the review's `intent` phase line names, not as this step's agent{{end}}. Brief it with only two things
besides them (on a change that touches UI also the two the last point below names: where the human's standing design rules are, and the hand-off's **Rules I bent** list):

- the human's own words and attachments: the ticket's instructions and every post and reply by the human,
  newest last, and the human's own answer on each decision card (the option they picked and their words,
  as the human's own reply), the latest comment that sent the ticket back weighing most, with their
  attachments;
{{if preview}}- the result: the preview link (from the preview step), its screenshots or recordings, and the diff at
  the current head.{{if roundIntent}} A workflow that checks intent at the end of each review round starts the head's
  preview before that check, and the preview step then reuses it.{{end}}
{{else}}{{if review}}- the result: the diff at the current head and the screenshots the review took (its `shots/`, the verify phase), when there are any
  (this workflow runs no preview step for this ticket, so there is no preview link and no screenshots from it; the
  screenshots of a UI change come from the review's own run).
{{else}}- the result: the diff at the current head and any screenshots the builder took (this workflow runs no preview and no review
  for this ticket, so there is no preview link and there may be no screenshots).
{{end}}
{{end}}

{{if preview}}The intent check always runs against a preview of the head it checks. Before the first intent run and before every
re-run (after a `does not match` fix round or any new commit), see whether a preview runs for the head being
handed off, whatever the preview step's place in the order: when none does (a commit since the preview
was started changed the head), go through the preview step again at that head, so the preview for that
head runs and fresh screenshots of the changed state are taken; brief the check with those, never an older head's.

{{end}}Never give it the builder's plan, the spec{{if review}}, the review's findings{{end}} or the options an agent put on a card:
it must not inherit their reading. The **Rules I bent** list of a UI change (rule numbers, where, why; nothing else of the
builder's) is the one thing of the builder's it gets: it says which rules were bent on purpose, never how to read the request. It returns one line per thing the human asked (`done as asked`,
`done differently (how)` or `not done`, with the evidence) and a verdict, `matches` or `does not match`. It
never asks the human, builds and edits nothing, and never answers a decision (`answer_decision`); it
writes its run report like every subagent.

- `matches`: go on. Any commit after a `matches` ({{if ci}}a CI fix, {{end}}a rebase or a merge of the base) changes the
  head, so the intent check runs again on the new head before the hand-off stands.
- `does not match`: back to the builder with the intent check's lines as the brief{{if review}} (that fix pass is run and
  posted by the agent the review's `Between rounds` line names), with the round's end time (`Round ended` in that `review.md`), and the reviewed commit (`Commit reviewed` in that `review.md`){{end}}, then your gate, then
  {{if review}}ONE more full review round (the review's phases all run again; a ticket with no review has only the
  gate), then the intent check again. Which budget rule applies depends on the review step's text of this
  workflow: where it says the round-end intent check counts as a round (Thorough and Maximum say so), a
  `does not match` is an ordinary round of the budget; in every other workflow it is outside the complexity's round budget. Either way the loop repeats until the check says `matches`: each `does not
  match` goes back again{{else}}the intent check again. A `does not match` is not a gate return: it goes back again{{end}}, with no card and no cap, until the check says `matches`. Nothing is asked here.
- A two-readings point the build took (its reading is recorded under **Readings I chose** in the summary, with the other reading) is a reading the human's words allow: a result that matches any reading the human's words allow is `done as asked`, even when the other reading is the one the check would pick, so this check accepts it and never asks.
- On a change that touches UI, the human's standing design rules are part of the human's words: the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review bundle, or `GET <board>/api/agent-setup/golden-rules-skill`). The brief names them, and gives the hand-off's **Rules I bent** list when there is one. A result that visibly breaks a rule in the part the ticket changed is `done differently (GR-<n>)`, unless the ticket's own words ask for it or the hand-off lists it under Rules I bent.

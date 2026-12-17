{{if firstSpec}}A second spec, written by a second, independent spec agent, so a reading the first one missed is caught
before anything is built.

- Start it the way the spec step starts the first, with the same brief (the instructions of the Team
  agent this step names, the project's `instructions`, the ticket's context, Focus, Known, Return, Done
  when; the two specs may be written by different Team agents),
  but with its own file, `WORKDIR/01-spec-2.md`, and **never show it the first spec** or its open
  questions: it must not inherit that reading. The two may run one after the other or at once; neither
  waits on the other's result.
- Reconcile them yourself, once both are written: the spec the builder gets is `WORKDIR/01-spec.md`,
  rewritten as the union of the two sets of criteria, the stricter reading kept where they differ, with a
  line under each criterion that only one spec had saying which. A criterion both wrote differently is not
  averaged: take the one that is testable, and say why.
- Every point where the human's words allow two readings with visibly different results, and every undecided product choice, is asked
  in the same set of cards as the spec step asks them: one `ask_decision` per point, all at once, the more
  cautious reading recommended, and the run blocks on them together (`BLOCKER: decision`). Where they differ
  only in detail, take the reading closest to the human's words and record the other under **Readings I chose** in the hand-off.
- `add_tasks` and the post `as` the agent this step names come once, from the reconciled spec, not from each. Post the
  reconciliation too (what each spec added), under the same agent.
{{if intent}}
**The plan check comes next, before anything is built.** Once the two specs are reconciled and
`WORKDIR/01-spec.md` is rewritten as the reconciled spec, the intent check runs once on the plan (its
step says how), briefed with only the human's own words and attachments and the reconciled spec's readings.
A `does not match` from it goes back to the reconciliation of this step (re-read the ticket and rewrite
`WORKDIR/01-spec.md`; where the human's words plainly allow two readings with visibly different results,
put the decision card), then the plan check again, looping until it says `matches` before the build starts.
{{end}}{{else}}The spec step is skipped for this ticket, so this is the only spec: there is no first spec to reconcile
with, and the spec the builder gets is this one, written to `WORKDIR/01-spec.md`.

- Start a subagent briefed as this step's Agent line says (the Team agent it names, with that agent's
  `instructions`), the project's `instructions`, the ticket's context (everything the claim step read: its instructions, the human's posts and replies, the
  decisions and their answers, the attachments), and a brief in four parts: Focus (the files the ticket
  names or its words point to, and the repo's rule files), Known (the worktree and branch, the project's
  check commands, `PORTS`, the repo's rule on what it may mention), Return (the spec's path and its open
  questions) and Done when (the spec is written to `WORKDIR/01-spec.md`; there is no diff yet).
- Then `add_tasks` with its acceptance criteria as the subtasks of the ticket's Implementation phase
  (`parentTaskId` = its id), unless the ticket's tasks already cover them, and post its result `as` the agent this step names
  (`post_update`, `progress: true`): the intent, the criteria, the two-readings points and product choices.
- Ask everything here, all at once, before any build, as the spec step says: every two-readings point
  and every undecided product choice gets its own `ask_decision` card (the readings as options, the
  spec's reading recommended); the run blocks on the cards together (`BLOCKER: decision`) and this agent
  never answers them. None: no card. A point that is not one of these takes the reading closest to the
  human's words, recorded under Readings I chose in the hand-off.
{{if intent}}
**The plan check comes next, before anything is built.** Once this spec is written to `WORKDIR/01-spec.md`,
the intent check runs once on the plan (its step says how), briefed with only the human's own words and
attachments and this spec's readings: its intent, acceptance criteria, Readings I chose and two-readings
points. A `does not match` from it goes back to this spec step to re-read the ticket (where the human's
words plainly allow two readings with visibly different results, put the decision card), then the plan
check again, looping until it says `matches` before the build starts.
{{end}}{{end}}

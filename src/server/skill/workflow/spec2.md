{{if firstSpec}}A second spec, written by a second, independent spec agent, so a reading the first one missed is caught
before anything is built.

- Start it the way the spec step starts the first, with the same brief (the instructions of the Team
  agent this step names, the project's `instructions`, the ticket's context, Focus, Known, Return, Done
  when; the two specs may be written by different Team agents),
  but with its own file, `WORKDIR/01-spec-2.md`, and **never show it the first spec** or its open
  questions: it must not inherit that reading. The two may run one after the other or at once; neither
  waits on the other's result.
- Reconcile them yourself, once both are written, by appending to the first spec and never rewriting it: the spec the builder gets is `WORKDIR/01-spec.md`, and the criteria the second spec has that the first lacks go at its end, each with a line saying it came from the second spec only. A criterion both wrote differently is not averaged: the testable one is appended under its own number, the stricter reading kept, and the first spec's criterion is marked `replaced by C<n>` with why.
- The decisive questions of both specs (at most three: a point the human's words allow two readings with visibly different results, or an undecided product choice; a question both raised is asked once, and the more cautious reading is recommended) go on the one card the spec step posts: every decisive question goes on the one card (an `ask_decision` card), all at once, and the run blocks on it (`BLOCKER: decision`). A two-readings point is always asked here, at the spec step: a card after the build is only for a product choice the spec could not have known. What the ticket already answers is never asked again (the spec step says how). The details of both specs are taken as defaults: the reading closest to the human's words, the other reading recorded under **Readings I chose** in the hand-off.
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
  check commands, `PORTS`, the repo's rule on what it may mention), Return (the spec's path, its decisive questions and its details) and Done when (the spec is written to `WORKDIR/01-spec.md`, every criterion names the file or the sentence it rests on, and there is no diff yet).
- Then `add_tasks` with its acceptance criteria as the subtasks of the ticket's Implementation phase
  (`parentTaskId` = its id), unless the ticket's tasks already cover them, and post its result `as` the agent this step names
  (`post_update`, `progress: true`): the intent, the criteria, the decisive questions and the details.
- Ask the decisive questions here, all at once, before any build, as the spec step says: one `ask_decision` card carries them all, each with its two readings and the recommendation, and its two options are the spec step's (**Take every recommended reading**, the first and recommended; **Answer each question in the reply**); the run blocks on the card (`BLOCKER: decision`) and this agent never answers it. Never ask again what the ticket's **The human's answers** (the human's own words) or **Choices the agent made** (readings already taken) settle. None: no card. The details take the reading closest to the human's words, recorded under Readings I chose in the hand-off.
{{if intent}}
**The plan check comes next, before anything is built.** Once this spec is written to `WORKDIR/01-spec.md`,
the intent check runs once on the plan (its step says how), briefed with only the human's own words and
attachments and this spec's readings: its intent, acceptance criteria, Readings I chose and decisive
questions. A `does not match` from it goes back to this spec step to re-read the ticket (where a decisive
question remains, put it on the decision card), then the plan check again, looping until it says `matches`
before the build starts.
{{end}}{{end}}

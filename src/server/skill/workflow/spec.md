A `RETRY` or re-queued run keeps the `WORKDIR/01-spec.md` its first run wrote and posted, unless `RETRY`
names it. A lane of a split ticket whose body carries its part of the parent's spec (**Escalation**)
writes all of that part, Intent and Classification included, to `WORKDIR/01-spec.md`. Otherwise start a
subagent briefed as this step's Agent line says (the Team agent it names, with that agent's `instructions`
from `get_project`), the project's `instructions`, the ticket's context (everything the claim step read:
its instructions, the human's posts and replies, the decisions and their answers, the attachments), and a
brief in four parts, so it reads only what matters. Focus: the
files the ticket names or its words point to, and the repo's rule files (`AGENTS.md`, `CLAUDE.md`,
`CONTRIBUTING.md`). Known (facts it does not rediscover): the worktree and branch, the project's check
commands, `PORTS`, and the repo's rule on what it may mention. Return: the spec's path and its two-readings
points and undecided product choices. Done when: the spec is written to `WORKDIR/01-spec.md` (there is no diff yet). Then:

- `add_tasks` with the acceptance criteria, unless the ticket's tasks already cover them, as the subtasks
  of the ticket's Implementation phase (`parentTaskId` = its id). A ticket with no tasks gets the
  project's default phases first (`add_tasks` with the names from `get_project` → `defaultPhases`).
- Post its result on the ticket `as` the agent this step names (the Agent line; `post_update`, `progress: true`): the intent, the criteria,
  the two-readings points and product choices. Posts made `as` one of the project's agents go to the ticket's Agents tab, the
  agents' working record; the human's tab, Main, gets only the summary, decision cards, your questions to
  them and your replies under their posts. Keep it that way.
- When the ticket has posts by the human that ask for something, answer each under that post (`comment`
  with `replyTo` = its id), never with a new top-level post: a reply with the plan now, and a reply with
  the result and its proofs once it is built (the summary step).
- Ask everything here, all at once, before any build. Every **two-readings point** (the human's words allow
  two readings with visibly different results) and every **undecided product choice** (the ticket does not
  settle it and the answer changes what counts as correct) gets its own `ask_decision` card: the readings as
  options, the spec's reading recommended. If there are any, move the ticket to `blocked` and end the run
  (`BLOCKER: decision`) once all the cards are posted; the run blocks on them together, never building on the assumption past the open card. No card, no block: the run goes on. The cards are the human's: this agent never
  answers them (`answer_decision`), and the BLOCKER line names the questions. A point that is not one of
  these takes the reading closest to the human's words, is noted in the hand-off under **Readings I chose**
  (the reading taken and the other reading), and is never asked.
{{if intent}}{{if !secondSpec}}
**The plan check comes next, before anything is built.** Once `WORKDIR/01-spec.md` is written, the intent
check runs once on the plan (its step says how), briefed with only the human's own words and attachments
and this spec's readings: its intent, acceptance criteria, Readings I chose and two-readings points. A
`does not match` from it goes back to this spec step to re-read the ticket (where the human's words plainly
allow two readings with visibly different results, put the decision card), then the plan check again,
looping until it says `matches` before the build starts.
{{end}}{{end}}

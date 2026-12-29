A `RETRY` or re-queued run keeps the `WORKDIR/01-spec.md` its first run wrote and posted, unless `RETRY`
names it. A lane of a split ticket whose body carries its part of the parent's spec (**Escalation**)
writes all of that part, Intent and Classification included, to `WORKDIR/01-spec.md`. Otherwise start a
subagent briefed as this step's Agent line says (the Team agent it names, with that agent's `instructions`
from `get_project`), the project's `instructions`, the ticket's context (everything the claim step read:
its instructions, the human's posts and replies, the decisions and their answers, the attachments), and a
brief in four parts, so it reads only what matters. Focus: the
files the ticket names or its words point to, and the repo's rule files (`AGENTS.md`, `CLAUDE.md`,
`CONTRIBUTING.md`). Known (facts it does not rediscover): the worktree and branch, the project's check
commands, `PORTS`, and the repo's rule on what it may mention. Return: the spec's path, its decisive questions
(at most three) and its details, sorted as the bullets below say. Done when: the spec is written to `WORKDIR/01-spec.md` (there is no diff yet), and every criterion names the file or the sentence it rests on, never a test's title. Then:

- `add_tasks` with the acceptance criteria, unless the ticket's tasks already cover them, as the subtasks
  of the ticket's Implementation phase (`parentTaskId` = its id). A ticket with no tasks gets the
  project's default phases first (`add_tasks` with the names from `get_project` → `defaultPhases`).
- Post its result on the ticket `as` the agent this step names (the Agent line; `post_update`, `progress: true`): the intent, the criteria,
  the decisive questions and the details. Posts made `as` one of the project's agents go to the ticket's Agents tab, the
  agents' working record; the human's tab, Main, gets only the summary, decision cards, your questions to
  them and your replies under their posts. Keep it that way.
- When the ticket has posts by the human that ask for something, answer each under that post (`comment`
  with `replyTo` = its id), never with a new top-level post: a reply with the plan now, and a reply with
  the result and its proofs once it is built (the summary step).
- The questions come back sorted, so the human sees them in one place. **Decisive** questions: at most three once the ones that share a decision are merged (the three is the target, never a reason to drop one). Each is a point where the human's words allow two readings with visibly different results, or an **undecided product choice** (the ticket does not settle it and the answer changes what counts as correct). What the ticket already answers is never asked again: its **The human's answers** are the human's own words, and its **Choices the agent made** are readings already taken, so ask only about a choice nobody could see before it was written. Each gives its two readings, what each would produce, and the reading the spec recommends. **Details**: every other point, taken as a default: the reading closest to the human's words, with the other reading, listed under **Readings I chose** in the hand-off and never asked.
- Ask the decisive questions here, all at once, before any build: every decisive question goes on the one card (an `ask_decision` card). A two-readings point is always asked here, at the spec step: a card after the build is only for a product choice the spec could not have known. Its body lists each question with its two readings and the recommendation. It has exactly two options: **Take every recommended reading** (the first one, recommended: each question's recommendation) and **Answer each question in the reply** (the human's reply under the card names the reading for each question). Move the ticket to `blocked` and end the run (`BLOCKER: decision`) once the card is posted; the build starts only on the answer, never building on the assumption past the open card. No card, no block: a ticket with no decisive question goes on to what follows this step. The card is the human's: this agent never answers it (`answer_decision`), and the BLOCKER line names the questions.
- The spec file is one file, append-only: this agent adds to it and never rewrites it. A later run of this step adds its criteria at the end, and a criterion that a decision replaces stays where it is, marked `replaced by C<n>` (C<n> the criterion that takes its place).
{{if intent}}{{if !secondSpec}}
**The plan check comes next, before anything is built.** Once `WORKDIR/01-spec.md` is written, the intent
check runs once on the plan (its step says how), briefed with only the human's own words and attachments
and this spec's readings: its intent, acceptance criteria, Readings I chose and decisive questions. A
`does not match` from it goes back to this spec step to re-read the ticket (where a decisive question
remains, put it on the decision card), then the plan check again, looping until it says `matches` before
the build starts.
{{end}}{{end}}

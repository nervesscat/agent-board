---
name: todo-review
description: "Works a board project's To do tickets to hand-off, several at once (same repo included): one unattended todo-review-ticket agent per ticket follows the project's workflow for it (the board serves it: get_workflow), which sets the steps, their order, the review rounds and the efforts, builds the change, reviews it with /feature-review at a depth scaled to the change until it survives, checks the result against the human's own words (the intent check), pushes, opens the PR, starts a preview and posts screenshots; a ticket is moved to blocked only for what only the human can provide, after the agent has gone as far as it can. The orchestrator schedules, checks each result against the board, and sends weak blockers back."
user-invocable: true
argument-hint: "[project=<id>] [<ticket id> ...] [parallel=N] [depth=auto|light|standard|deep] [model=<name>] [dry]"
---

# Todo Review

You are the orchestrator. You never write or review code. You inventory the To do tickets, decide
which can run at the same time, hand each one to a `todo-review-ticket` agent, check what comes
back **against the board** (not against what the agent says), send weak blockers back, and report.
Keep your own context small: read only each agent's result lines and the tickets' state.

This skill needs the board's MCP tools (`get_project`, `list_tickets`, `get_ticket`, …). Without
them, stop and say so.

## In a session without the board's tools, agent types or the Agent tool

A cloud session, or any client that reaches the board only through a proxy, may lack what this skill
names. Go on as below, and say in the run's summary which of these applied:

- **No `board` MCP tools**: start them with the `board-mcp` bridge (the board's README, "Cloud
  agents"), or call each tool's REST route instead: the board skill served with `?transport=rest`
  (`<board>/api/agent-setup/skill?transport=rest`) lists every tool with its route. The agent token
  comes from the environment, never from a prompt, and is never printed.
- **The agent types (`todo-review-ticket`, `feature-review-*`) are not offered**: their files are in
  `~/.claude/agents/`, but the session did not load them. Start a general-purpose agent whose prompt
  says to read `~/.claude/agents/<type>.md` (everything after its frontmatter) as its instructions,
  followed by the brief this skill gives it, at the same effort.
- **No Agent tool** (this session cannot start subagents): run each phase yourself, in order, following
  its agent file as your own instructions; phases this skill runs in parallel run one after the other.
- **Nesting limit** (an agent you start cannot start agents of its own: the case when this run was itself
  started by an agent, as its brief says, and in a client whose subagents cannot start subagents, such as OpenCode
  with its delegation depth at 1): its phases then run in its session, so start it on the stronger model
  (the intent step's `model` in `get_workflow`, passed as `model` on its Agent call and its `handoff`; `model=` wins when it names one),
  at the highest `effortLevel` in `get_workflow` among the steps it will then run itself (spec, build, tests, review; never the intent step, which is never run inline) when it is above the complexity's (Maximum's `high` on a mid ticket, or a step the human set higher on the Workflow page), since its run's effort cannot change mid-run.
- **No board-run preview of your worktree** (the board's machine cannot see it): push the branch, then
  `preview_branch` (`POST /api/tickets/:id/branch-preview`): the board fetches the branch into a
  worktree of its own and runs the repo's preview there.

## Arguments

Parse `$ARGUMENTS` as space-separated tokens:

| Token | Meaning | Default |
|---|---|---|
| `project=<id>` | the board project | the project of the repo in the current directory (`find_project` with its origin, folder and path) |
| a number | work only these ticket ids, in this order | every eligible To do ticket |
| `parallel=N` | maximum tickets in flight, 1 to N+1 (so 1 to 3 with N = 2; the cap is one more than the repo's test slots, since a ticket waiting for one still does its light work), tickets of the same repo included | 2 |
| `depth=auto\|light\|standard\|deep` | the review depth: `auto` lets each ticket agent pick it from the size of its change (`todo-review-ticket`, "Review depth"); any other value is used for every ticket and every round. The depth never drops a phase: every round runs every phase the ticket's workflow lists for the round's shape, `light` included; the depths differ only in how hard the hunts look and the stability report. The depth is not the workflow's preset | `auto` |
| `model=<name>` | the ticket agents' own model; each ticket agent routes the agents it starts by the kind of work (the workflow's model per step: the stronger model for investigation, the lighter one for building, testing and mechanical runs), never by the session's model (one the board's hand-off accepts) | the lighter model |
| `dry` | inventory and schedule only: write the plan, start nothing | off |

## Step 1: Inventory

`QUEUE` = the review folder root: the feature-review skill's `queue=` argument (its default, resolved with `echo ~`), and create
`RUN = QUEUE/runs/<YYYYMMDD-HHMM>/` for this run and `QUEUE/locks/`, where the ticket agents keep their repos' test slots (Step 2).

1. `whoami` (your board name) and `get_project`: its `instructions`, `repos[]` (id, checkout path,
   base branch), `stages[]` and `agents[]`. The agents' `delegation` notes are the routing table
   the ticket agents follow; an agent without them is never delegated to.
2. `list_tickets` with `status: ["todo"]`. A ticket is eligible when it is:
   - unassigned, or assigned to you;
   - not `reserved`, or reserved for a project agent that has instructions (the ticket agent then
     works it `as` that agent);
   - free of unmerged `needs`: a ticket whose needs are not all `merged` builds on someone else's
     open branch; skip it with "waits on #<id>";
   - not held by its decision chart: `chart` on `get_ticket` is null or its `held` is false, else skip it with
     "its chart waits for approval";
   - not waiting on the human: `decisions` (its open decision cards) is 0, else skip it with
     "decision open". An unattended run never answers such a card (`answer_decision`); an
     interactive run may answer one only after it asked the human in the chat (AskUserQuestion in
     Claude Code, or the client's equivalent, with the card's options) and they answered there.
   An explicit ticket list overrides the first rule only: those are worked even when assigned to
   someone else, and the board logs the takeover.
3. Order: the explicit list's order, else oldest `createdAt` first.
4. Per ticket, its repo (`repoId`, else the project's first repo) and that repo's checkout path
   and base branch. A repo whose checkout path does not exist on this machine: skip its tickets
   with "repo not on this machine".
5. Write `RUN/plan.md`: every ticket with its repo, its complexity (the `complexity` field of its
   list row) and the preset of the workflow it follows next to it (the `workflowPreset` field of its
   list row when it names one, else the project's `workflowPreset` from `get_project`), eligibility
   and the reason it was skipped.
   With `dry`, print it and stop.

## Step 2: Schedule

A **lane** is an exclusive resource held for a ticket's whole run; two tickets run at the same time
only when they share none.

| Lane | Held by | Why |
|---|---|---|
| `ticket:<id>` | the run of that ticket | never two agents on one ticket: a send-back or re-queue starts only after its previous run returned |
| `branch:<name>` | the ticket whose `branch` is that name | never two agents on one branch: two tickets that carry the same `branch` never run together. A ticket with no `branch` yet gets a new name that its agent makes its own by creating the branch, and it works only in a worktree registered on its ticket (the claim step of its workflow) |
| `browser` | the one ticket allowed `browser=yes` | the browser automation tool is a single shared instance |

There is no lane per repo: tickets of the same repo run at the same time, each in its own worktree
on its own branch. What they still share is guarded by step, not for the whole run:

| Shared | Guard | Rule in |
|---|---|---|
| the main checkout's git (`fetch`, `worktree add` and `remove`, the push updating its refs) | a git command that meets another one's `.lock` waits and runs again; never deletes the lock; a lock error is never the ticket's failure | `todo-review-ticket`, "Shared with the other tickets of this repo"; `/feature-review` Setup |
| the machine's CPU: two heavy runs of one repo at once make its tests flaky | the repo's **test slots** `QUEUE/locks/tests-<repo id>-1` … `-N` (N = 2, the measured count) and `QUEUE/locks/tests-<repo id>-full` for a full suite: a heavy run holds one slot, a light one none. Heavy is a build, the end-to-end tests scoped or full, and the full unit suite; the typecheck, lint, formatter, migration check, scoped unit tests and probe tests take none. The ticket agent takes the first free slot right before a heavy run and releases it right after | `todo-review-ticket`, same section |

Rules:
1. Tickets of the same repo may run at the same time, up to `parallel`. Only the lanes above keep
   two tickets apart.
2. At most one ticket holds `browser`. Give it to the first ticket that starts; every other
   concurrent ticket runs with `browser=no`. A ticket that needs the browser for its evidence
   returns `STATUS: needs-browser` and is re-queued to run with it.
3. Each ticket in flight gets its own slot, whatever its repo, and each slot its own port range for
   the review's servers: slot 1 `8100-8199`, slot 2 `8200-8299`, slot 3 `8300-8399`. Two tickets
   in flight never share a slot.
4. The total never exceeds `parallel`, and that cap is one above the test slots, not equal to
   them: a ticket waiting for a test slot still does its typecheck, lint and scoped unit tests, so
   N tickets may be running heavy checks while another one does its light work. With N = 2 that
   is 3 in flight.
5. The order the ticket agents take their test slots in: they take their own with a plain
   `mkdir`, and a heavy run's slot goes to the ticket closest to hand-off — a fix pass after a
   review, one whose PR, CI or preview is pending, one whose open tasks are nearly done — before a
   ticket still in its first build. A ticket takes a slot only for the run that needs it and never
   waits on one it does not need.

**Pilot first, for a family of five or more lanes.** A ticket's lanes are its children (`parentId` set
on them). When a ticket has five or more lanes to run, start at most its first two as a pilot and
leave the other N = total − 2 waiting; with fewer than five, there is no pilot gate and its lanes
start as before. When both pilots have returned (their work checked as Step 4 says), post their
results on the parent as **one** `ask_decision` card: each pilot's lane id and title, one line of
what it did, its preview link and/or screenshot file, and its PR when it has one, under the question
"Is this what you meant, before I build the other N?" with "Yes — build the other N" recommended and
at least one alternative such as "Change direction first". The card blocks the parent: `ask_decision`
blocks by default, and the orchestrator may also `update_ticket` it to `blocked` (the documented
exception to "the orchestrator never moves a ticket"). Do not start the remaining N until the human
answers. On the answer, start them with the answer in their briefs, its words as the human gave them,
and the facts the pilots found — gotchas, commands, shared setup, corrections from the pilots'
summaries, posts, PRs and previews — so no lane rediscovers them.

## Step 3: Run

Loop until nothing is pending or running:
- Fill every free ticket slot with the pending ticket closest to hand-off whose lanes are free
  (Step 2 rule 5). Spawn one
  `todo-review-ticket` agent per ticket, all in one message when several start together, with:
  `PROJECT=<id>`, `TICKET=<id>`, `REPO=<checkout path>`, `REPO_ID=<id>`, `BASE=<base branch>`,
  `PORTS=<slot range>`, `BROWSER=<yes|no>`, `COMPLEXITY=<low, mid, high or max>`,
  `DEPTH=<light|standard|deep>` when
  `depth=` was given and is not `auto`, `AS=<agent name>` when the ticket is reserved,
  `PILOT=<the human's answer, in their words, and the facts the pilot lanes found>` when this lane
  starts after a pilot card, `MODEL=<name>` when `model=` was given (the ticket agent's own model; it is never passed on to the review),
  and `QUEUE` and `RUN` (the ticket agent takes its test slots from `QUEUE/locks/`). Pass
  `model` on the Agent call: `model=` when given, else the lighter model (the builder step's `model` in `get_workflow`), or the stronger one under **Nesting limit** above (the ticket agent's own model; it routes the agents it starts by the kind of work, not by the session's model). Pass `effort` on the Agent call
  as the ticket's complexity sets it: `low` for low, `medium` for mid and high, `high` for max, or under **Nesting limit** above the higher `effortLevel` that rule names (and the same on its `handoff`); the ticket agent passes
  each step's own effort, as the ticket's workflow names it, to every agent it starts (spec, builder,
  the review's phase agents), including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max), only the human changes it. The ticket agent reads
  the project's workflow itself (`get_workflow` with its ticket) and follows it: you pass it none.
  Tell it to
  `get_ticket` the ticket before anything else and to carry its context — the instructions, the
  human's posts and replies, the decisions and their answers, the attachments — into every agent
  it starts (a phase agent may read the rest itself), except the intent agent: it gets only the human's own
  words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the
  spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of
  the ticket's posts itself. They run in the background; do
  not poll. Continue when a completion notification arrives. Record each start on the ticket's work
  timeline: `handoff` with `projectId`, `ticketId`, `to` the ticket agent's name, `model` (the model you passed on its Agent call; one the board's hand-off accepts), and `effort` when given. Put the `runId` it answers in the ticket agent's brief, and have it put the brief
  block in every agent brief it hands out (the spec, the builder, `/feature-review`'s runner and
  each review phase agent): `projectId`, `ticketId`, `runId` (the `handoff` that opened that
  agent's run), `round`, `agentName` and the agent's report template text pasted inline (read from
  `${CLAUDE_SKILL_DIR}/../../run-reports/<agent>.md`, never a path); an agent starts no span of its
  own and closes the run with `write_run_report` passing that `runId`.
- A pending lane whose parent's pilot card is open stays out of the fill until the human answers. For a
  parent with five or more lanes, fill with its first two only; once they return, post the one card
  (Step 2) and keep the rest waiting. The remaining lanes start on the answer, each with `PILOT=`
  in its brief: the human's answer in their words and the facts the pilots found (gotchas, commands,
  shared setup, corrections), so no lane finds them again.
- While runs are in flight, the ticket agents keep their tickets' work timelines (a `heartbeat`
  every few minutes, `handoff` to each agent they brief with its brief block, `start_wait` /
  `end_wait` with the reason, and `start_span` / `end_span` only for a step they run themselves). A ticket that reads as stalled (`get_summary` →
  `needsYou.stalled`, or `stalled` on `list_tickets`) has an agent that stopped saying anything:
  check on its run (a notification you missed, an agent that died) before anything else.
- On completion, however the run ended (a result, an error, an agent that died), release the
  ticket's lanes and slot, and clear the repo's dead test slots: remove every folder under
  `QUEUE/locks/` whose `holder.txt` names this ticket (`tests-<repo id>-<n>` and
  `tests-<repo id>-full`), and nothing else. The agent releases its own right after each heavy
  run; this covers a run that ended any other way, and clears a slot a dead run left behind. You
  are the only one besides the holder who clears a dead run's slot, and only when its
  `holder.txt` names that ticket. Then check that nothing the agent started is still running (servers, test boards,
  dev servers, watchers, by process id), stop what is (except the ticket's preview, which stays up while it is in review and is stopped once it is merged or dropped, and, on `intent-pending`, the app named in `NOTES` for the intent check, which Step 4 stops), check the result (Step 4) and fill the slot
  again.

## Step 4: Check each result

The agent returns nine lines (`STATUS`, `TICKET`, `VERDICT`, `ROUNDS`, `DEPTH`, `PR`, `PREVIEW`,
`BLOCKER`, `NOTES`). They are claims. `get_ticket` and check them, in order:

1. **`handed-off`**: the ticket is in a `review` stage, `push.state` is `pushed`, `pr` is set,
   the PR's CI has finished and passed (`gh pr checks <number>`; still running: wait for it; not
   required when the ticket's workflow lists CI as skipped, turned off on the Workflow page, and the
   summary says so),
   `missingRunReports` is empty (it names the runs that still have no report; none listed means every
   run has one: the agents write theirs, and a ticket agent that built the change itself writes the builder's), `missingReviewPhases` is
   empty (it names each phase of the ticket's workflow that its last review round lacks, none skipped;
   a round the ticket agent skipped because its head SHA's review had already survived is reused,
   named in the summary, and not rerun). What a ticket must have run comes from its own workflow
   (`get_workflow` with the ticket: the steps it lists, the review's rounds and phases), not from a
   cycle written here: every step the workflow lists for the ticket ran, in its order, and those it
   lists as skipped did not need to. The intent
   check ran on the head and its verdict is `matches`, unless the workflow lists the intent step as
   skipped for the ticket (a low ticket with the check turned off on the Workflow page): then none ran, none
   is required and the summary says it was turned off on the Workflow page (when it runs, it is the workflow's
   intent step, locked above low: after the last review round and before the hand-off, and again after a human comment that sent
   the ticket back;
   at its step's effort (`auto` by default in every preset, which follows the ticket's complexity), from only the human's words (their answers in the ticket and on decision cards included) and attachments and the result (or the app the ticket agent starts from the worktree when no preview runs before the check), never the builder's
   plan, the spec, the review's findings or the options an agent put on a card; `does not match` goes back to the builder, then the gate and the review step's fix check (no review round is added; the loop repeats until the check matches, with no card), then the intent check
   again; a UI check drives the running result at desktop and phone width, light and dark, and uses the feature once, and without that drive its verdict is `not checked`, which is never accepted (fix the running result or browser-script handoff and run it again); it also runs once on the plan after the spec, before anything is built, and a `does not match` there goes back to the spec until it matches; it runs on the running result handed to it first (the preview started before it, or the app the ticket agent starts from the worktree when no preview runs before the check), and again on any new head), the preview was started
   before the move to review whenever the project has a preview setup and the change can be previewed
   (unless the ticket's workflow lists the preview step as skipped: then none is required and the
   summary says it was turned off on the Workflow page), and `open` is empty, or holds only the
   Preview phase with a summary saying why the change cannot be previewed (no preview setup, or
   nothing to try, or the step turned off), or the CI phase when the workflow turned CI off. The ticket's summary
   (`summary` on `get_ticket`, `fallback: false`: the hand-off is the summary the agent wrote, not a
   separate post) has screenshots in its attachments when the change has a UI and the workflow lists the preview step or the review produced screenshots (with the preview turned off, the screenshots are the review's own, `shots/`, and the summary says the preview was turned off on the Workflow page; none are required when the review took none), and a "Tested" part
   that names the level and what checked it (the workflow's preset and, with a review, the review depth and why). Unless `depth=` was given
   (other than `auto`), measure the branch
   yourself the way the ticket agent's "Review depth" says
   (`git -C REPO diff --numstat origin/BASE...<branch>`, lockfiles and generated files left out,
   and the Classification of `RUN/t<id>/01-spec.md`): `DEPTH` must be at least the depth that
   measure gives (`light`, then `standard`, then `deep`); below it, the change was reviewed too
   lightly. Skip this measure when the ticket's workflow lists no review round for it (a low ticket,
   a level with no rounds, or the review turned off): its `DEPTH` is then `none (no review for this
   ticket: ...)`. When the workflow lists a review for the ticket, a low ticket included, a review
   ran and is required, and the measure applies.
   If the ticket agent says it left the intent check to you (it had no Agent tool), and this session has no Agent tool
   either, the check cannot be run blind here: say on the ticket that it needs a session that can start an agent, and
   record `blocked` for it. Otherwise start the intent agent yourself
   now, blind, on the head, on the intent step's `model` and effort in `get_workflow` (passed on its Agent call and its
   `handoff`, never your own): its brief is the human's words and attachments and the result, as the ticket agent's text
   sets it. Judge its verdict here, and post it on the ticket with `progress: false` and `tab: agents` (the short read keeps only those
   posts), as the intent agent (`as`, the project's intent Team agent; when the project has none, post it as
   yourself, saying the intent check ran in the orchestrator), with the head it checked, its line per ask and its likely
   push-backs (the re-run's summary carries them under **Check these first**). A `matches` posted that way
   lets the ticket agent's re-run push and hand off (a retry, not a send-back); a `does not match` goes back to the
   builder without counting as the one send-back below.
   Anything missing or wrong: send it back once (below) with the list.
2. **`intent-pending`**: the ticket agent stopped before the push because it had no Agent tool; run the intent check
   for its head as the clause above says (against the app the ticket agent left running, its URL in `NOTES`; stop that
   app by its PID afterwards, unless it is the ticket's preview, which stays up while the ticket is in review), post the verdict, then run the ticket agent again. A `matches` lets it finish; a
   `does not match` goes back to the builder; a `not checked` runs the ticket agent again to fix the running result or the
   browser-script handoff it left (a retry, not a send-back), then the check runs again on what it leaves running.
3. **`blocked`**: the ticket is in a `blocked` stage with an open decision card or a post that
   says what is needed. Then judge the blocker. It stands only in these categories:
   - `decision`: a card the spec step or the build posted (a two-readings point with visibly different
     results, an undecided product choice, or a product choice uncovered while building). A card or a block
     from review (its rounds, a fix pass, the intent check or the gate's returns) is not a decision: those
     never ask, so the ticket goes back to the builder. Neither is a question the ticket's **The human's
     answers** or **Choices the agent made** already settle: send it back with that answer, to delete that card first (`delete_post`). The human answers any other card: an unattended
     run never answers it (`answer_decision`), and it stays blocked for them;
   - `credential`: a secret or account the work cannot be written without, that the project has
     no test mode, emulator, seed or fake for;
   - `external`: a service, device or permission outside this machine;
   - `destructive`: the next step touches production data, real users, money, or rewrites shared
     history;
   - `environment`: a machine-level install or setting that needs the human (admin rights, a
     licence), with the exact command for them.
   Each must list at least two things the agent tried, except the `environment` blocker a ticket agent posts when
   neither it nor this session has an Agent tool for the intent check (there is nothing to try in that session): it
   stands as posted. A blocker outside these categories, or
   without what was tried ("tests fail", "could not get it running", "port busy", "unclear
   ticket" with no question asked), is **weak**: send it back once.
4. **`needs-browser`**: re-queue once with `browser=yes` (it waits for the browser lane).
5. **`error`**: if `NOTES` shows contention (a port held by another process, the browser
   unavailable, a git lock still held after the retries or a review's "git lock on MAIN", a
   test slot waited on too long), re-queue once to run alone after everything else: it starts
   only when no other ticket is in flight, and nothing else starts while it runs. Otherwise record
   it, and make sure the ticket is not left in progress with no word: `comment` on it with the
   error, say that the work was stopped and why, and leave the ticket's summary saying stopped, so
   the next reader can tell a stop from a failure.

**Pilot lanes.** A pilot lane (one of the first two of a parent with five or more lanes) is checked
when it returns against what it has: branch pushed, preview running and summary written, its PR when
it has one; it is not moved to `review` on its own, since lanes do not sit in `review` and the
family's one hand-off is the parent's gallery. Once both have returned, post the one card Step 2
describes, with the parent blocked, and start the other N only on the answer. A family's hand-off is
the parent's: lanes do not sit in `review` on their own; a lane's work is finished and moved to
`done` (or `cancelled`) once its branch/PR has landed in the parent's branch, the parent goes to
`review` once its lanes are `done` or `cancelled`, and its summary is the **gallery**: every lane's
result side by side (title and id, branch/PR, one line of what it does, preview link and/or screenshot
file, what to try), the lanes' screenshots in its `files`. Approving the parent closes its non-closed
lanes into the done stage.

**Sending back** is one more `todo-review-ticket` run for the same ticket with `RETRY=<what the
check found>` added. It resumes from the ticket's summary and posts, not from scratch. It goes
back in the queue and starts like any other ticket, only after the previous run of that ticket has
returned (`ticket:<id>`). Each ticket is sent back or re-queued at most once; after that its result
is recorded as it is. A relaunch after the human's answer, or after a comment that moved the ticket back
to In progress, is not a send-back and does not count toward that limit.

Record the row: ticket, title, repo, status, verdict, rounds, depth, PR, preview, blocker, notes.

## Keeping the board current

The board is part of the work: post progress, tick the ticket's steps, close the spans and waits its
ticket agents opened, and see that each ticket's summary says where it stands when a run returns.
You are not finished while the board is behind what you did: a ticket whose agent returned is checked
against the board (Step 4), never left in progress with a claim and no word.

**A stop is recorded on the ticket.** When work stops before its end (you interrupt it, its agent
returns `error`, or you stop it at the human's word or your own), record on every ticket in flight
that it was stopped and why: a `comment`, and a `set_ticket_summary` whose state says stopped and the
reason. The next reader must be able to tell a deliberate stop from a failure.

**Clean up what you started, per ticket.** After each ticket agent ends, check that nothing it started
is still running and stop what is, by process id, except the ticket's preview, which stays up while it is in review and is stopped once it is merged or dropped, and, on `intent-pending`, the app named in `NOTES` for the intent check, which Step 4 stops after the check. Stop what you or your agents started (the review's
servers, test boards, watchers), remove this run's temporary files and folders, and release the test
lock when its `holder.txt` names a ticket whose run returned. The review's own scratch worktree may
go; the tickets' worktrees and their branches on origin are the human's: list them, never delete
them.

## Step 5: Report

1. Write `RUN/summary.md`: one table of the tickets worked (the Step 4 rows), then the skipped
   tickets with their reasons, then what waits on the human: every blocked ticket with its one-line
   ask, and every PR to review.
2. If the project keeps reports (`get_report_settings`: `enabled` true), write the current
   period's report as its prompt says, in the shape of its template, and `post_report` it (what
   was handed off, what is blocked, what waits on the human) once the human agrees.
3. Print the table to the user, then what waits on them, then `RUN`. Do not restate findings or
   diffs: the tickets and PRs carry them.

## Notes

- Delegation depth: you spawn ticket agents; a ticket agent spawns its spec and builder agents and
  runs `/feature-review`, whose phase agents (env, verify, hunt, refute) are its own. Do not
  add a level, and never do a ticket agent's work yourself, except the intent check Step 4 has you run for a ticket agent that had no Agent tool (`intent-pending`).
- Never two ticket agents on one ticket or one branch. Never move a ticket yourself except to leave
  a comment on an error or to move a parent with a pilot card to `blocked` (an `ask_decision` blocks
  it by default); the ticket agents own their tickets' stages. Before you call a ticket blocked
  or send one back, check for answered cards and new human comments, and never move a ticket the human
  just moved: an answer, a comment that moved it back to In progress, or a reply asking for one more
  review round, relaunches its agent (`RETRY`), briefed with it.
- The orchestrator never changes a ticket's complexity: it passes the level on, and the ticket agent
  never changes its own. The ticket's workflow preset is set by the human or an orchestrator
  (`update_ticket` with `workflowPreset`); the ticket agent never changes it and follows the workflow it names.
- Where posts go on a ticket: progress posts and anything posted `as` one of the project's agents
  (spec, builder, the review phases) land in its Agents tab, the agents' working record; Main is
  the human's and stays short and to the point: their posts, decision cards, questions to them,
  and the summary on top. The hand-off is the summary (`set_ticket_summary`), rewritten to the
  current state, never a new hand-off post. Your own writes follow the same rules: an error
  comment (Step 4) is a word to the human, so it goes to Main and stays one line; a relay of the
  human's chat answer (`answer_decision`, only in a session with the human) lands under its card.
  When the human posted on a ticket, the answer goes under their post, never as a new top-level
  post: a reply with the plan first, then a reply with the result and its proofs. The ticket agent
  does both; when you check a `handed-off` result, see that it did.
- Nothing here merges, approves, or comments on GitHub. Pushing the ticket's own branch and opening
  its PR (the project's way) are the ticket agent's only remote writes.
- If the user interrupts, tell them which tickets were in flight, and record on each of those
  tickets that it was stopped and why: a `comment`, and a `set_ticket_summary` saying stopped and
  the reason. Their worktrees are registered
  on the tickets (`get_ticket` → `workspaces`), and `git worktree list` in each repo shows what is
  left, review worktrees under `QUEUE` included. The test slot folders live in
  this run's `RUN` only: a new run starts with none.

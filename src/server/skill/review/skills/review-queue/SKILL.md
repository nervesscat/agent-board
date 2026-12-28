---
name: review-queue
description: "Reviews every open pull request across one or more repos by delegating one unattended /feature-review run per PR, scheduling runs in parallel only when they cannot contend for the same repo, ports, or browser, checking each result, re-queuing the ones that failed for environmental reasons, and writing a queue summary."
user-invocable: true
argument-hint: "[<repo path> ...] [<PR number> ...] [build] [deep] [force] [drafts] [post] [parallel=N]"
---

# Review Queue

You are the orchestrator. You never review code. You inventory the open PRs, decide
which can run at the same time, hand each one to a `feature-review-runner` agent, check
what comes back, and produce a PDF report. Keep your own context small: read only the
runner's summary lines, never a review's findings.

Nothing is ever pushed, committed, or changed on GitHub by this queue. Fetching, and a
PR comment only when `post` is given, are the only remote operations, and the runners
carry the same rule.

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
  with its delegation depth at 1): its phases then run in its session, so start
  it on the stronger model (the hunt phase's `model` in the review's `phases` of `get_workflow`; for a repo with no board project, the `model` in `feature-review-hunt`'s frontmatter; passed as `model` on its Agent call; `model=` wins when it names one).
- **No board-run preview of your worktree** (the board's machine cannot see it): push the branch, then
  `preview_branch` (`POST /api/tickets/:id/branch-preview`): the board fetches the branch into a
  worktree of its own and runs the repo's preview there.

## Arguments

Parse `$ARGUMENTS` as space-separated tokens:

| Token | Meaning | Default |
|---|---|---|
| a path that is a directory | a repo to include | the current working directory |
| a number | review only these PR numbers (applies to every listed repo) | all open PRs |
| `mine` | only PRs where the user's review is requested (`--search "review-requested:@me"`) | all open PRs |
| `model=<name>` | model for the runner agents; given, it is passed to every phase as its model, which overrides each phase's own. Without it each runner runs on the lighter model (it is mechanical) and each phase on its own model (the workflow's routing: the stronger model for spec, hunt, refute and intent) | each phase's own model |
| `frontend=<path>` | UI repo checkout passed through to every review; each review then starts the dashboard against its own backend and drives it, so every review holds the browser lane and they run one at a time | none |
| `deep` | pass through to every review | off |
| `force` | review PRs even if the ledger or the board already has a review of their current head SHA, and include PRs with merge conflicts | off |
| `drafts` | include draft PRs | off |
| `post` | pass through: each fresh review posts itself as a PR comment | off |
| `parallel=N` | maximum concurrent reviews, 1 to 3 | 2 |
| `build` | on the board, after the reviews, also work the project's To do tickets with `/todo-review` (see **On the board**) | off |

## Step 1: Inventory

`QUEUE` = the review folder root: the feature-review skill's `queue=` argument (its default, resolved with `echo ~`), and create
`RUN = QUEUE/runs/<YYYYMMDD-HHMM>/` for this run. For each repo, from its directory:

1. `gh auth status` must succeed. If it does not, stop and tell the user.
2. `gh pr list --state open --limit 100 --json number,title,headRefOid,headRefName,baseRefName,isDraft,mergeable,updatedAt,url,author,files`,
   adding `--search "review-requested:@me"` when `mine` was given.
3. Drop PRs not in the explicit number list when one was given. Drop drafts unless
   `drafts`. Drop `mergeable == CONFLICTING` unless `force`, recording "skipped:
   conflicts with base" in the summary.
4. Read `QUEUE/ledger.jsonl` if it exists. A PR whose repo and
   `headRefOid` already appear in a non-stale entry is dropped unless `force`, recording
   "already reviewed: <verdict>, <path>" in the summary.
5. A PR whose `QUEUE/<repo-dir>-pr-<N>/CLAIM.md` exists, is less
   than 6 hours old, and has no ledger entry for that PR written after the claim, is
   being reviewed by another session. Drop it, recording "in flight elsewhere: <claim
   contents>", and cite that directory's `summary.md` in the report if it exists by the
   time the PDF is built. Re-check this right before launching each
   runner, since claims can appear while the queue runs.

## Step 2: Classify for scheduling

Scheduling needs only a rough idea of what each review will touch. Do not read the code.

Per PR, from `files[].path`:
- `ui` if any path ends in `.tsx .jsx .vue .svelte .html .css .scss` or lives under a
  directory named `frontend`, `web`, `ui`, `client`, or `components`.
- `static` if every path is documentation, an image, a license, a CI workflow, or a
  lockfile-free config with no code. Static reviews need no runtime.
- `runtime` otherwise.

Per repo, once:
- Ports it declares: grep `docker-compose*.yml`, `compose*.yml`, `.env.example`,
  `Makefile`, `package.json`, `Procfile`, and the main entry file for 4 or 5 digit
  numbers that read as ports. Note whether an override exists for each (`PORT`,
  `<NAME>_PORT`, `${VAR:-8080}`, a `--port` flag). A port with no override is **fixed**.
- Write the inventory and classification to `RUN/plan.md`.

## Step 3: Schedule

A **lane** is an exclusive resource. Two reviews may run at the same time only when they
share no lane. Lanes:

| Lane | Held by | Why |
|---|---|---|
| `repo:<path>` | every non-static review of that repo | one app, one compose stack, one test store, mostly fixed ports |
| `port:<n>` | every runtime review of a repo that declares fixed port `n` | two repos with a fixed 8080 cannot both start |
| `browser` | every `ui` review | the browser automation tool is a single shared instance |

Rules:
1. Never two reviews of the same repo at once, static ones excepted.
2. Across repos, run in parallel when their fixed ports do not overlap. Overridable ports
   never conflict: each concurrent slot gets its own allocation range, slot 1
   `8100-8199`, slot 2 `8200-8299`, slot 3 `8300-8399`.
3. At most one `ui` review at a time, and it is the only review allowed `browser=yes`.
   Every other concurrent review runs with `browser=no` and records its UI criteria as
   unverified; if such a PR later needs the browser, it can be re-run alone.
4. The total never exceeds `parallel`. Each review spawns up to five agents and starts
   servers, so 3 is the ceiling.
5. Order: the explicit PR list order if one was given; otherwise oldest `updatedAt`
   first within each repo. Whenever a slot frees, take the first pending PR whose lanes
   are all free.

When in doubt whether two reviews conflict, serialize them. A wrong guess costs a
re-run, not correctness: the environment agent refuses busy ports, so contention shows
up as an unverified result, never as a review of the wrong code.

## Step 4: Run

Loop until nothing is pending or running:
- Fill every free slot with the first pending PR whose lanes are free. Spawn one
  `feature-review-runner` per PR, all in one message when several start together, with:
  `REPO=<abs path>`, `TARGET=<number>`, `PORTS=<slot range>`, `BROWSER=<yes|no>`, `ROUND=1`,
  `MODEL=<name>` and `EFFORT=<level>` when given, and the pass-through flags. Pass `model` on the
  Agent call: `model=` when given, else the lighter model (the builder step's `model` in `get_workflow`; for a repo with no board project, leave `model` off: the runner's agent file names it), or the stronger one under **Nesting limit** above. When the PR is a ticket's, pass `effort` on the Agent call and `effort=` to the runner as the ticket's complexity
  sets it (`low` for low, `medium` for mid and high, `high` for max). On the board, before spawning
  a runner whose PR has a ticket, call `handoff` on that ticket with `to` the runner's `agentName`
  (its last segment must name the runner role: e.g. `review-queue/runner-1`, or `runner-1` with no
  prefix; a name like `runner-pr-<N>` is not read as a runner), `model` (the model you passed on its Agent call; one the board's hand-off accepts), and `effort` when given;
  capture the `runId` it answers. Put the runner's brief block in its brief: `projectId`,
  `ticketId`, `runId`, `round` (1), `agentName` and the full text of `run-reports/runner.md` pasted
  inline (read it from `${CLAUDE_SKILL_DIR}/../../run-reports/runner.md`, never a path); the runner
  starts no span of its own and closes that run with `write_run_report` passing its `runId`.
  Without the board or a ticket, give the block's other fields and say the board is unavailable.
  Runners run in the background; do not poll. Continue when a completion notification arrives.
- On completion, release the runner's lanes and slot, check the result (Step 5), then
  fill the slot again.

## Step 5: Check each result

The runner returns eight lines (`STATUS`, `VERDICT`, `CHECKS`, `COUNTS`, `SHA`, `REVIEW`,
`SUMMARY`, `NOTES`). Apply, in order:
1. `STATUS: error`: record it. If `NOTES` shows contention (a port held by another
   process, browser unavailable), re-queue the PR once to run **alone** after everything
   else finishes. Otherwise it stays an error in the summary.
2. `VERDICT` starts with `STALE`: the PR received new commits during the review. Fetch
   the new `headRefOid` and re-queue once at the end.
3. `VERDICT` is `COULD NOT VERIFY` and `NOTES` names a port or browser problem:
   re-queue once, alone. If the reason is credentials or a missing service nobody can
   provide, keep the result.
4. Sanity: the `REVIEW` path exists and `SHA` matches the inventory's `headRefOid` (or
   the refreshed one for a re-queued PR). Anything else is recorded as an error.
5. Record the row: repo, PR, title, short SHA, verdict, the three checks, counts,
   review path, summary path, notes.

Each PR is re-queued at most once.

## Step 6: Report

1. For every PR that ended in `STATUS: error` after its re-queue, write a stand-in
   `RUN/<repo>-pr-<N>/summary.md` in the same format as
   the summary template of the feature-review skill (`summary-template.md` in its bundle folder): *What it does* from the PR
   title and body, *How to test it* as "not established: the review could not run",
   *Findings* as one line with the error reason, and the checks `NO`, `NO`, `YES` with
   "not verified" as the reason. Every PR in the inventory gets a page.
2. Build the PDF from the summaries in queue order:
   ```
   python ${CLAUDE_SKILL_DIR}/build_pdf.py --out RUN/report.pdf --title "Review queue <date>" <summary.md paths...>
   ```
   The script renders with a headless Edge or Chrome and falls back to fpdf2; if it
   prints that no renderer was found, tell the user where the HTML is.
3. Write `RUN/summary.md`: one table per repo with PR, title, SHA, verdict, the three
   checks, counts, review path, notes; then the skipped PRs with their reasons.
4. Print the tables to the user, then the PDF path and the queue directory. Do not
   restate findings: the review files and the PDF carry them.

## On the board

When the board's MCP tools are available and a repo belongs to a board project (`find_project`
with its origin, folder and path), the board is the queue, and the project's agents are the team.

**Read the team first.** `get_project` → `agents`: each has `instructions` (its brief) and
`delegation` (when to call it, what to give it, what it returns, what comes next). The delegation
notes are your routing table. An agent without them is never delegated to. The default set is
`spec`, `builder`, `env`, `verify`, `hunt`, `refute`, `merge`, `intent` and `runner`; the human may
have renamed, rewritten or added some, so route by the notes, not by these names.

**Reviews.** Step 1's inventory comes from `list_prs` (status `pending`, not `on_hold`), not
`gh pr list`; the board's queue is what the human wants reviewed. A PR whose head SHA already has
a result in `list_review_results` (with `sha`), or a ledger entry for that SHA from any target (a
review of its branch before the PR, such as `/todo-review`'s, included), counts as reviewed and is
skipped, unless `force`. Each
runner gets `ticket=<id>` (the PR's `ticket`, as `list_prs` names it) so the review reports on the board (the
feature-review skill's **On the board** section), and the `handoff` to it opens its run and gives it
its brief block (Step 4); after Step 5, check that a result for that SHA
is in `list_review_results`, and record it yourself with `post_review_result` from the runner's
summary if not.

**The plan follows the workflow.** With `ticket=<id>` and no `phases=`, a runner's plan is the one the
ticket's workflow gives (the feature-review skill's **The plan**): a project on the Light workflow is
reviewed by one reviewer, and a ticket whose workflow lists no review gets the six standard phases. The
runner reads both `phases=` and `agents=` of the ticket's workflow from `get_workflow` (it prints them
together per run), so the human's Team picks for the review phases apply here too. Do not pass
`phases=` to change the plan, and pass `agents=` only to override the workflow's picks. The runner's `NOTES` names the plan it used, and the queue summary
carries it per PR.

**Building** (`build` only). After the reviews and their report, run the `todo-review` skill through
the Skill tool for the same project, passing `parallel` through, and `model` only when it names the ticket agents'
own model (there it never reaches the review's phases, which keep their own models). It works the To do
tickets through the build cycle of the project's workflow (`get_workflow`, which the board serves; each
`todo-review-ticket` agent reads it for its ticket and follows it), one agent per ticket, with its own
scheduling and report. The workflow sets each ticket's steps and review rounds, by the ticket's
complexity: a ticket the workflow gives no spec step and no review (a low ticket) has no spec agent and
leaves no review record; the rounds a ticket gets are the workflow's for its level (max is for work
built from scratch, a whole site or app or a new product; a feature in an existing codebase is at most
high). Every agent it starts for a ticket runs at the effort its workflow step names (the Agent tool's
`effort`), including the intent agent, which runs at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max). Do not
work tickets yourself.

## Notes

- Delegation depth: you spawn runners, runners spawn the review's phase agents. Do not
  add a level.
- Never read a `review.md` yourself beyond what the runner already summarized. If the
  user wants details on one PR, point them at its path.
- If the user interrupts, tell them which reviews were running; their runners' teardown
  may not have completed, so `git worktree list` in each repo and
  `docker ps --filter name=fr-` show what is left to clean.

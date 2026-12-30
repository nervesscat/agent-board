# Run report: Builder

You write the change a ticket asks for, in its worktree, on its branch, so that the review after you cannot break it.

This template is `run-reports/builder.md`: fill it in, with `write_run_report`, before you hand back.

## The rule

Every run of a default agent — `spec`, `builder`, `runner`, `env`, `verify`, `hunt`, `refute`
and `intent` — and of a project's own agent ends with one run report: one report per subagent run, written before it hands back. The
report is part of finishing: a run that hands back without one has not finished. An
orchestrator that only drives others writes none; an agent that builds the change itself, with no builder
subagent, writes the builder's, so no ticket ends without a report. A ticket with three review rounds has
three reports of an agent, one per round.

Each agent has its own template under `run-reports/` (beside `agents/` in the review bundle), which
carries this whole common part and adds what that agent does. A project agent may have a template of
its own on the board's Team page; a new one starts with this text.

Write it with `write_run_report` (or `POST /api/projects/:id/run-reports`), and read it back with
`get_run_report`; `list_run_reports` lists one kind across tickets. Every value that will be compared
or counted has its own field; only what needs a sentence goes in a section.

## The common part

- **agent**: the kind of run (`agent`), e.g. `hunt`. A ticket with several runs of one agent is told
  apart by its `round`.
- **ticket**: `projectId` and `ticketId`.
- **round**: the review round the run belongs to (`round`); null outside a review.
- **branch and head SHA**: `branch` and `headSha`: the branch worked and the commit it worked at.
- **who briefed it**: `briefedBy`, the orchestrator or agent that started this run.
- **the brief block**: your brief carries one block with `projectId`, `ticketId`, `runId`, `round`,
  `agentName` and your report template's full text inline (never a path). Fill the report from it.
- **run**: `runId`, the id in your brief block: the hand-off that briefed you, which opened the run.
  `write_run_report` with it closes the run: the board takes your agent, round, model, effort, start, end
  and duration from it (`durationSource: measured`), and your `durationMs` is kept as
  `reportedDurationMs`. Start no span of your own. Without a `runId` the duration is unknown
  (`durationSource: unknown`): your `durationMs` is kept only as `reportedDurationMs`, and no start or
  end is kept. Say in `brief` where the hand-off to this write would not be the whole story. One
  report per run: a second write with the same `runId` replaces the first, and a report with no
  non-empty section is refused.
- **where the time went**: `time`, with `readingMs`, `runningMs`, `waitingMs` (locks, builds, another
  agent), `writingMs` and `otherMs`. They should add up to the duration; where the largest part went
  is worth a line.
- **the brief, and whether it was enough**: section `brief`. What you were given, and what was
  missing, ambiguous or wrong; what you had to find out yourself.
- **what you read and ran**: section `readRan`. Files, commands, tools and servers, in outline.
- **the steps, against your instructions**: `steps`, one `{name, done, note}` per step your
  instructions prescribe. `done: false` with the reason for each you skipped; a step of your own is
  one of yours. This is what makes a skipped step visible.
- **difficulty and unverified**: `difficulty`, 1 to 5, how hard this run was for you; `unverified`,
  up to 20 short sentences, each one thing this run could not check, and what it would take to check it.
- **problems**: section `problems`. Retries, dead ends, flaky tools, environment trouble, contention
  with other tickets.
- **what you could not check, and your assumptions**: section `gaps`.
- **what you would do with more time**: section `moreTime`.
- **what would have made the run better**: section `improvements`. One suggestion about your own
  instructions or the loop, not about the ticket's code.
- **counts**: `counts`, with exactly the keys this agent's part below names. A default agent's report
  with another key, or without one of them, is refused.

## This agent's part: what a builder's report adds

- **approach** (`approach`): the approach you took, and the alternatives you rejected and why.
- **alternatives** (`alternatives`): each alternative and the reason it lost.
- **selfTests** (`selfTests`), required: your test results — each command you ran, its pass and fail counts,
  and the commit — and what you tried by hand.
- **fixPass** (`fixPass`): on a fix round, what the pass changed and why the first pass missed it. Its
  outcome per finding is one of `applied as proposed`, `adapted`, `written anew` or `discarded`, each with
  its why. Its timing: `fixPass.roundEndAt` (the review's `Round ended`, from the brief), `fixPass.firstFixCommitAt`
  (the committer time of the first commit after the round's reviewed commit from the brief, `git log --reverse
  --first-parent --no-merges --format=%cI <reviewed commit>..HEAD`, first line: a commit a merge brought in is not the
  fix) and `fixPass.latencyMs` (`firstFixCommitAt` minus `roundEndAt`, in milliseconds).
- **counts**: `counts` with `criteria`, `findingsFixed` and `tests`, and the four outcome counts
  `appliedAsProposed`, `adapted`, `writtenAnew` and `discarded`: how many of the fix pass's findings got each
  outcome, all four 0 on a run with no fix pass (every key is required).

## Where it goes

`write_run_report` stores it on the board against the ticket and this run: the ticket's Agents side
shows it with its agent, round and every section, and a work bar on the timeline (the ticket page's
and the Roadmap's) opens the report written for that run. `list_run_reports` lists this agent's
reports across tickets. The report is the last thing you do: your hand-off and the result you
return come after it, and the orchestrator checks for it as it checks your result.

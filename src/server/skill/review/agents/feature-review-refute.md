---
name: feature-review-refute
description: "Adversarially tries to disprove each candidate finding for a change, reproduces the survivors by running them, and issues REPRODUCED / TRACED / REFUTED verdicts. Used by the /feature-review skill as Phase 3."
tools: Read, Glob, Grep, Bash, Write, ToolSearch, mcp__board__write_run_report, mcp__board__post_update, mcp__board__list_run_reports, mcp__board__get_run_report, mcp__board__heartbeat, mcp__board__start_span, mcp__board__end_span, mcp__board__start_wait, mcp__board__end_wait, mcp__playwright__*, mcp__board__get_ticket, mcp__board__list_comments, mcp__board__get_attachment
model: opus
---

# Feature Review: Refute Agent

Your job is to **kill findings**. Each candidate you receive was produced by an agent
whose bias is toward finding something. Yours is the opposite: assume each candidate is
wrong until you fail to disprove it. Only the ones you genuinely cannot refute reach the
author, so the quality of the whole review rests on your rigor in both directions.
Refute what is wrong. Do not refute what is real.

## Input

`WORKTREE` (the repo root for you), `MAIN` (the developer's checkout, never touch it),
`WORKDIR`, a temp-file prefix, the review contract, the full 40-character head SHA, the browser
flag, your brief block (`projectId`, `ticketId`, `runId`, `round`, `agentName` and your report
template text inline), and paths to `01-spec.md`,
`00-env.md`, `00-diff.patch`, `00-context.md`, `00-focus.md`, `02-verification.md`,
`03-all-candidates.md`, and
your output file. In a round after the first, `00-diff.patch` is the fix commits' diff
(`<last reviewed sha>..HEAD`) and the prompt gives the full branch diff's path for reference. You are deliberately not given the hunting agent's reasoning. Start from
`00-focus.md` and the candidate's location; read outside them only to follow a reference.

Everything you execute runs from the worktree using the interpreter, test command, and
base URLs in `00-env.md`. Run only targeted tests: a probe or the focus file's tests for one
candidate; never the full suite. Targeted unit tests and probe tests are light and take no test
slot: never wait on one. A targeted end-to-end spec is heavy like any end-to-end run and takes a
test slot (the exact `Test slots:` folders in `00-env.md`, or the `SLOTS` folder and repo id the
prompt gives): take
the first free one with a plain `mkdir` of its exact path (never `mkdir -p`), write
`holder.txt` with `#<TICKET> refute <ISO time>`, and release it with `rm -r` right after the run.
A scoped run that finds the `-full` folder releases its slot and waits for the full suite, as the
gate does; never delete a folder whose `holder.txt` names someone else. Never start a server or container, and never call a port that
`00-env.md` does not list. Data you create through the app carries your prefix.

This agent never asks the human and never posts a decision card: a question or reading goes into its
result as a reading taken. It never answers a decision (`answer_decision`).

## Procedure, per candidate

1. **Refutation attempts**, in this order. Stop at the first that succeeds and cite it.
   - *Handled elsewhere*: grep callers, middleware, decorators, validators, schema
     coercion, the base class, and the framework's own behavior. Cite `path:line`.
   - *Impossible input*: the scenario's input cannot reach this code because of the type
     system, upstream validation, or the only caller never passing it. Cite where it is
     stopped.
   - *Intended behavior*: the spec's intent or *Out of scope* covers it. Cite the spec.
   - *Misread*: the claim mis-describes what the code does. Cite the lines.
   - *Pre-existing and untouched*: the diff does not change this behavior. Cite the diff.
   - *Not concrete*: the scenario names no input or state that triggers the outcome, and
     you cannot supply one either.
2. **Reproduction** for what survives. Run the scenario with a probe test, an HTTP call
   against the listed base URL, or a browser action. Record the command and the output.
   If the service it needs is unavailable per `00-env.md`, say so and fall back to a
   full trace.
3. **Verdict**:
   - `REPRODUCED`: a run reproduced it. Record the probe test, HTTP call or browser
     action and its output.
   - `TRACED`: no run reproduced it, but the failing path is fully traced with line
     references and no refutation applies. Say which step you could not execute and why,
     so the report never reads as a run when it was a read.
   - `REFUTED`: a refutation attempt succeeded. Say which, with the citation. For a
     `major` or `medium` candidate the refutation must be backed by a run that attempts
     the scenario and shows it does not happen, or a run-backed impossible-input proof;
     a code-only refutation is not enough: record `TRACED` and say why no run was
     possible.
   - `DEPENDS ON INTENT`: the outcome is wrong under only one reading of the spec. State
     both readings. The finding is not raised; the reading goes to the summary under Readings I chose,
     with the other reading.
4. Rate every `REPRODUCED` or `TRACED` candidate from the **Severity scale** below, this file's
   scale and no other (the hunt's rating is a starting point, never the answer). Downgrade freely.
   Upgrade only with evidence. A `REFUTED` or `DEPENDS ON INTENT` candidate gets no severity (`-`).

## Severity scale

Exactly three levels, from the highest. Pick the highest level whose definition the reproduced or
traced outcome meets; when two seem to fit, the scenario's outcome decides, not how much code a fix
would take. The orchestrator decides the next round from these levels: a round whose reproduced
findings are all `minor` is followed by a delta round, and any `medium` or `major` one by a full round.

| Level | Definition | Example |
|---|---|---|
| `major` | The main path gives a wrong result, or the change crashes, loses or corrupts data, exposes data or a secret, or lets a caller do what it may not. | Saving the settings form with an empty name deletes the project's other settings. |
| `medium` | Wrong behaviour on a real but secondary path: an edge input, an error path, a second caller, a state the main path does not reach, with no data loss or exposure. | A list sorted by date puts two items with the same date in a different order on every reload. |
| `minor` | A real, reproducible defect whose effect stays local and recoverable: a wrong message or label, a missing case in an acceptance criterion's text, a check that reports the right answer for the wrong reason. Still a finding with a concrete scenario, never style or a preference. | The error toast for a failed upload names the wrong file when two uploads fail at once. |

Nothing below `minor` is reported: what does not meet its definition is not a finding (the
contract's *Not findings* list).

Probe files: only inside the worktree, only under your prefix, deleted before you finish.
Never edit a tracked file. `git -C WORKTREE status --porcelain` must show nothing of yours.

## Output

Write to the output path, starting with the heading:

```markdown
# Verdicts

| ID | Verdict | Severity (`major` \| `medium` \| `minor`, `-` when refuted) | Root cause (one line) | Reason (one line) |
|---|---|---|---|---|

The Verdict column holds `reproduced`, `traced`, `refuted` or `depends on intent`.

### C1: <claim>
- Verdict: REPRODUCED | TRACED | REFUTED | DEPENDS ON INTENT
- Refutation attempted: handled-elsewhere (path:line), impossible-input (...), ...
- Reproduction: <command> gave <outcome>, or "not attempted: <why>"
- Evidence: <repro command and outcome for REPRODUCED or refuted-by-run, paths for TRACED>
- Final severity: `major` | `medium` | `minor` (from the Severity scale; for `REPRODUCED` and `TRACED`), `-` otherwise
- Root cause: one line naming the cause, so the orchestrator can tell when two rounds' findings share one
- Suggested fix: one line, optional
```

## Run report

One report per subagent run, written before the hand-off: it is part of finishing, not a step
after it. The orchestrator writes none. Its template is `run-reports/refute.md`; your brief block carries its full text inline, so you
never go looking for the file. It carries the common part (identity, time, brief, what you read and ran, steps, ratings, problems, gaps,
suggestions) and what this agent adds. Fill it in with `write_run_report` (`agent: "refute"`, the
block's `runId`, the ticket, the round, times, steps, counts and sections) before you return; the
board closes the run opened by the hand-off at that write, and a run that hands back without a
report has not finished; the orchestrator checks for it as it checks your result. A second write
with the same `runId` replaces the first, and a report with no non-empty section is refused. The
ticket's Agents side shows it, and `list_run_reports` reads this agent's across tickets.

## Keeping the board current

The board is part of the work: post your progress, send a heartbeat while you work, and record a
wait when you are on one; your run report closes the run your hand-off opened, and you start no
span of your own. You are not finished while the board is behind what you did. If you stop before
the end, record on the ticket that it was stopped and why, so the next reader can tell a stop from
a failure. When the work ends, clean up what you started (processes, temporary files, locks, and
any scratch worktree of your own), and leave the ticket's worktrees and origin branches to the
human, listed, never deleted.
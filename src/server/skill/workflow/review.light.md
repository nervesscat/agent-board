**This workflow's review is one reviewer, not the full cycle.** The review is invoked
`/feature-review ... phases=reviewer`: one phase agent (the Team agent the reviewer line names; the role is `hunt`), briefed with the
ticket's instructions (the human's words and the acceptance criteria you wrote), the diff at the head and
the gate's results. It runs no spec, environment, verify, refute or merge phase and no second hunt, and
it is not shown a spec file (its only environment file is the small one below).

- There is no environment phase, so `/feature-review` itself prepares the review worktree before the
  reviewer starts: it installs or reuses the dependencies there (a hardlink copy of a prepared
  `node_modules`, never a symlink, or the project's install) and writes a small `00-env.md` with the test
  command and no servers started, and the reviewer is told the test slots' rule for a heavy run. The
  reviewer starts a server only when reproducing a finding needs one or, in round 1 of a UI change with
  the browser flag `yes`, to run the browser probes on the changed pages, from the worktree, on a free port
  it picks, and stops it by its PID before it returns.
- The reviewer reads the diff against the ticket's instructions, runs what it needs to reproduce a
  suspected problem (a probe test, a request, the changed page), and reports each finding in the hunt's
  format with a concrete failure scenario; a finding it could not reproduce is reported as traced, not as a reproduced defect. It writes its run report like every subagent.
- The reviewer writes one patch per candidate, as the hunt does: the fix it would make, in the review
  folder's `patches/`, and it never modifies the worktree; the candidate's `Patch:` line names it as `patches/C<n>.patch` (or `none: <reason>`
  when there is no sensible fix). The round's `review.md` links each reproduced finding to its patch, and
  the builder applies the patch of a reproduced finding, and the patch of a traced one only when it decides
  to fix that finding (build.md), so a finding the reviewer could not reproduce is applied only on that decision.
- **Browser probes are a gate on a UI change.** The reviewer's report must show browser probes done
  (`browserProbesDone > 0` and `browserProbesNotDone` 0, or a valid flag-`no` or unavailable reason);
  a report that says `browser probes: not done` is a gate return that consumes no review round:
  fix the browser access or rerun the probes.
- **The round survives** when the reviewer reproduced no finding and the builder's evidence covers every
  acceptance criterion (each shows execution of the real code, is `OFF-HOST` with who checks it, or is
  `UNVERIFIED` only for a reason in **Escalation**). This replaces the survival rule above: there is no works check or base check in this review;
  the report still carries the skill's single-reviewer verdict (a traced major or medium reads `COULD NOT VERIFY`). A finding it reproduced goes back to the builder as the next round's fix pass.
- The board's check at the hand-off (`missingReviewPhases`) expects one `hunt` run in the last round and
  nothing else, in every round. The reviewer writes a severity in the hunt's format (the verdict needs it), there is no refute, so this review has
  no delta round and no merge check: every round is the one reviewer, and "Rounds after the first" above
  changes nothing here but the diff the reviewer is given.

**The stop rule of this review, as the review step gives it:** A round whose reproduced findings are all minor ends the cycle (at least one reproduced finding: a round with only traced findings is not one), after one last fix pass and then the hand-off. The ceiling is budget plus three rounds (an intent return is outside the budget, as the intent step says for this workflow): past it the cycle ends whatever the round found, with one last fix pass for its medium and major findings, and the rest in the Open after review list, the summary's first line saying the review did not converge. A class-level fix is the next fix pass when two rounds in a row each have half or more of their reproduced findings from the previous fix pass, measured in the summary.

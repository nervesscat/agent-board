{{if !spec}}**When the workflow lists no spec step for this ticket** (a low ticket, or a workflow without one), there
is no spec and no spec agent: write its acceptance criteria yourself from its instructions. `add_tasks`
with them as the subtasks of its Implementation phase (`parentTaskId` = its id), unless its tasks already
cover them (a ticket with no tasks gets the default phases first). The builder's brief then uses the
ticket's instructions as its spec. The build asks, before it writes any code, its decisive questions (at most three: a point where the human's
words allow two readings with visibly different results, or an undecided product choice) on one `ask_decision`
card, each with its two readings and the recommendation, and exactly two options (**Take every recommended reading**, the first and recommended; **Answer each question in the reply**); the ticket blocks only if there is one. Never ask again what the ticket's **The human's answers** (the human's own words) or **Choices the agent made** (readings already taken) settle. The details are taken as defaults. A point that is neither takes the reading closest to the
human's words and is recorded under **Readings I chose** in the summary. A product choice uncovered later, while
building, goes on its own card stated as "uncovered while building". {{if review}}On a fix pass after a review round or an intent
return it never asks: it takes the reading and records it under Readings I chose.{{else}}A fix pass never asks: it takes the reading and
records it under Readings I chose.{{end}}

{{end}}
Start a subagent briefed as this step's Agent line says (the Team agent it names, with that agent's
`instructions` from `get_project`), the project's `instructions`, the ticket's context (everything the claim step read: its instructions, the human's posts and replies, the
decisions and their answers, the attachments), {{if spec}}`WORKDIR/01-spec.md`, {{end}}and a brief in the
same four parts. Focus: {{if spec}}the spec's Surfaces and their tests{{else}}the acceptance criteria and the files they touch{{end}}. Known: the worktree and branch, the
**Tests**, **Failing tests** and **Speed** rules at the top of this workflow, the
project's check commands scoped as the gate runs them, with the **Local test flags**, never the full unit
or end-to-end suite (the CI step has them), `PORTS`, the repo's rule on what it may mention,
and the test slots' rule as written in **Shared with the other tickets of this repo** (the `SLOTS`
folder, the holder line `#<TICKET> builder <ISO time>`, the first free slot before each heavy run,
released right after it). Done when: every criterion has its check, the scoped checks pass, and the work
is committed on the branch, never pushed. Return: the commits, what changed per criterion or finding, and its
**test results**: each command it ran, its pass and fail counts, and the commit, which is the head it returns.

**A change a person sees or uses** (a page, a component, a form, a flow, a message): the brief's Known
also names the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review bundle, or `GET <board>/api/agent-setup/golden-rules-skill`). The builder reads them
before it designs and follows them, and its return also lists **Rules I bent** (the rule, where, why) and
**Extras I added** (what it added beyond the ticket's words), each `none` when there is none.

On a later round{{if review}} (the fix pass, after a review round or after an intent return: run by the agent the review's
`Between rounds` line names for it, which may be another Team agent than this step's){{end}} the brief carries the findings and failed criteria to fix, each with its scenario,{{if review}} the patch each
reproduced or traced finding has (the path the review gives in its `review.md`, or `none: <reason>`),
the round's end time (`Round ended` in that `review.md`), and the reviewed commit (`Commit reviewed` in that `review.md`),{{end}} and the Focus is only their `path:line` and
their tests: the builder does not re-read or rework the rest of the change. {{if review}}{{if preview}}A reply under the early look's "Direction OK?" post that changes the
ask goes in it first, as the human's words. {{end}}It names the review's kept probe scripts (`WORKDIR/probes/` of the review's own folder, not this ticket's), which the builder reruns on its fix. {{end}}A fix pass reruns only what its findings touch: the failed end-to-end spec file(s) and the
unit files related to the changed files (`vitest related <changed files>`, or the project's equivalent),
not the whole gate, and returns its test results at its new head. When it returns,
release any slot it left behind if `holder.txt` still names your ticket. Post its summary `as` the agent this step names (the Agent line){{if review}}, except a fix pass (after a review round or after an intent return): that summary goes `as` the agent the review's `Between rounds` line names for the fix pass, with no `as` when that line names a built-in agent (it is no Team agent), the same as the Agent line says for a built-in role{{end}}.

{{if review}}**Applying the patches (a fix pass).** Each finding that has a patch starts from that patch, not from a
fix worked out again. Apply the patches in finding order: `git -C <worktree> apply --check` first, then
`git -C <worktree> apply`, then run the finding's test. For each finding record one outcome, with its
why, in the run report's `fixPass`:
- `applied as proposed`: the patch applied unchanged, its changes are only the ones the finding needs (a hunk in code the finding did not touch is dropped first, and the finding is then `adapted`), and its test passes.
- `adapted`: the patch needed edits to apply, or to fit a fix an earlier finding in this pass made; say what changed.
- `written anew`: there was no patch (`none`), or it did not apply or did not fix the scenario; say why.
- `discarded`: the finding is not fixed in this pass, and its patch is dropped; say why.

The builder applies the patches of the findings it fixes and discards the rest. A finding with two patches (two
hunts proposed different fixes for it): apply the first that passes its check, and drop the other, with its why, in
that finding's entry in `fixPass`. The finding has one outcome, not one per patch: the outcome of the patch applied, or
`written anew` or `discarded` as it ends if neither passes. A traced finding's
patch is applied only when you decide to fix that finding, and it is recorded the same way. A patch is
never applied to the worktree without its check and the finding's test.

{{end}}{{if !spec}}**With no spec: the builder codes and verifies itself.** Its brief is the same, with the ticket's
instructions in place of `WORKDIR/01-spec.md` and its criteria in place of the spec's Surfaces. It is done
when every criterion is checked by a test that runs the real code (not a mock) or by running the real
code, and the scoped checks pass; the work is committed on the branch. Its return gives the evidence per
criterion: the test's name, or the command and what it showed.{{end}}

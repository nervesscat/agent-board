The ticket's summary (`set_ticket_summary`, not a new hand-off post), the one post the human reads on top
of Main. Its first line is its state line, and **Readings I chose** is its first section, right after that line, so the human sees every default in one place: each reading the cycle took where the human's words allow two
readings with visibly different results (the spec's, the build's or a late one), the reading taken, the other
reading and the spec line it touched; `none` when there was none. It is what the intent check accepts.

{{if intent}}**Check these first**, right after **Readings I chose**, before what the change does: the latest intent check's likely push-backs, up to three, one line each with its kind (`narrow reading`, `wrong at first sight` or `manual step in an automatic flow`) and its evidence in `files` (or attached): a screenshot on a UI result run, or the file path with its line or exact excerpt on a non-UI result run; `none` when the check listed none (a push-back is not a failure verdict: it says what the human may object to first, so they read it before anything else); {{end}}Then, short and to the point: what the change does and its current state, {{if review}}each review round's verdict
in one line and what is **Open after review** (`none` when nothing is), {{end}}any failing test the change did not cause that stays, with its cause, the PR link, {{if preview}}the preview link and exactly what to try there{{else}}what to try (the
preview step is skipped for this ticket, so there is no preview link; the summary says this workflow runs no preview for the ticket){{end}}, how it was tested (the checks
and the e2e summary; {{if review}}the review's verdict and counts{{else}}the builder's evidence per
criterion{{end}}), any fake used at an edge and any contract hit you judged legitimate, and {{if intent}}the intent check's
verdict in one line{{else}}one line saying the intent check was turned off on
the Workflow page{{end}}, with {{if preview}}the screenshots in `files`{{else}}{{if review}}the screenshots of a UI change in `files`, which come from the review's own
run (its `shots/` folder, the verify phase), since the preview that would take them is turned off{{else}}any screenshots of a UI change in `files` (this workflow runs no preview and no review for the ticket, so there are
none unless the builder took them){{end}}{{end}}.
{{if review}}

{{end}}
{{if intent}}
The **Check these first** section carries the latest result intent check's likely push-backs (up to three),
never the plan check's (those may be named to the ticket agent only), each one line with its kind and
its evidence in `files` or attached: a screenshot on a UI result run, a file path with its line or exact
excerpt on a non-UI result run, and `none` when there are none. The sections keep their order: **Readings I chose**,
**Check these first**, what the change does, its state, the proofs, **Rules I bent**, **Extras I added**.

{{end}}
For a change a person sees or uses, built by the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review bundle, or `GET <board>/api/agent-setup/golden-rules-skill`),
the summary also carries, right after Readings I chose, **Rules I bent** (each rule the change bent, the builder's and
any the intent check noted, saying which the intent check found: the rule as `GR-<n>`, where, why) and **Extras I added** (what the cycle added beyond the human's words, for the human to
keep or send back), each `none` when there is none.

"How it was tested" names the level (`low`, `mid`, `high` or `max`) and the workflow's preset. {{if review}}With a
review it also says which review depth ran and why: the depth, and the measure that put the change there
(lines and files, the classes that decided it), or that the human chose it (`DEPTH`).{{else}}It names the gate's
results and no review depth.{{end}}

When a summary is already there (an earlier round, a rework), rewrite it to the state now, with `change`
saying in one line what changed; the board keeps the earlier versions. Then the result reply under each of
the human's posts you answered with a plan (the spec step), with its proofs.

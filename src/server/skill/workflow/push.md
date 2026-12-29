{{if intent}}Only after the intent check returned `matches` on the head being handed off.{{else}}This workflow lists the intent check as skipped for the ticket (a low ticket with the check turned off on the
Workflow page): no intent check is run, none is required before the push, and the summary says it was turned
off on the Workflow page.{{end}}

1. **Bring the base in.** `git -C REPO fetch origin BASE`. When
   `git -C <worktree> merge-base --is-ancestor origin/BASE HEAD` fails, the base moved: merge `origin/BASE`
   into the branch and run the gate's checks on the merged head. A conflict or a failure goes to the
   builder, then the gate.{{if review}} No review round follows.{{end}}{{if intent}} The intent check runs again on the new head.{{end}}
2. `git -C <worktree> push -u origin <branch>`; `get_ticket` → `push.state` is `pushed`, and the board
   ticks Pushed. The push updates `REPO`'s refs: a lock error is retried as **Shared with the other
   tickets of this repo** says.
3. Any unmerged branch yours builds on: `update_ticket` with `needs`.

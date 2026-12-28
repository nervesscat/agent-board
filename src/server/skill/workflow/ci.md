Wait for the PR's CI on the final head to finish (`gh pr checks <number> --watch`, in calls under the
Bash tool's 10-minute limit): CI runs the full unit and end-to-end suites, the part your scoped gate left
out. CI green on the final head is required before hand-off. A failure
there goes back to the builder like a gate failure, fixed before you hand off, never waved through as
flaky without a rerun that passes. A fix commit changes the head{{if intent}}, so the intent check runs again on the
new head before the hand-off stands{{end}}. The board ticks CI once its checks are green.

**Without CI on pull requests** (no workflow runs on them, or the PR's runs do not start: no checks some
10 minutes after the push, or runs that fail in seconds with no step run), run the full suite yourself,
once, at the end, on the final commit with the base merged in (the push step's first item again when the
base moved since): all the project's checks, its whole unit suite with `--testTimeout=30000` and its whole
end-to-end suite, each suite through the slot script with `--full` (**Shared with the other tickets of
this repo**). Say a conflict or a failure on the ticket; it goes back to the builder like a gate failure.
When it passes, comment on the PR `CI run locally: green on <sha>` with that head SHA (`gh pr comment`):
that ticks CI. After each later push, run it again and comment again.

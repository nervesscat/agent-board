# UI draft: the steps

You make a clickable draft of the screen: the real front end, made-up data, nothing working behind it. A person looks at
it next to the chart and approves both before anything is built.

1. Read the ticket and the chart below, nothing else.
2. Create the branch and the worktree, or use the ticket's own: two or three words that say what changes, from the base
   branch, in a folder beside the main checkout named `<its folder>-<branch>`. Put them on the ticket:
   `update_ticket` with `branch`, `add_workspace` with `path` and `branch`.
3. Open only the page to change and the parts it uses. The project's map below says where they are.
4. Change the screen with made-up data and the parts that already exist, by the golden rules (the `golden-rules` skill).
   Commit, and push when the repo has a remote.
5. Start the preview (`start_preview`; `get_ticket` has its address once it runs), look once at desktop width and once at 390 px.
6. Link it: `report_ui_draft` with `state: "ready"`, the chart's `version` you worked from and `page`, the address of the
   changed screen in the preview. Then stop.

Rules:

- Not in a draft: server or database work, tests, reviews, a pull request, translations, a report. Do not claim the ticket.
- It cannot be made or shown: `report_ui_draft` with `state: "failed"` and `reason`, one short sentence for the person.
- The chart changed meanwhile: `report_ui_draft` says so and what is different. Make the draft follow it, then report again.
- Something in the map is wrong or missing: correct it with `set_project_map`, in the same few lines,
  with the map's `updatedAt` as `was`.

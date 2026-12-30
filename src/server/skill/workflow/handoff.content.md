Every item, in order, as the board skill's hand-off checklist says. The board ticks the phase Summary itself as its fact holds; you tick Implementation and its steps (`set_task_done`).

1. Implementation and its subtasks ticked (`set_task_done`).
2. `update_ticket` to `review`, and read its answer: `missingRunReports` names each subagent run the timeline recorded without its report, so get those reports written before the hand-off stands. **No ticket ends without a run report**: when you made the draft yourself, write one (`write_run_report` with `agent: builder` and the `runId` of your build span) before this move, one to three plain sentences per section.
3. Then `open`: fix every task it lists and check again. The summary must be written at the last change to the draft (Summary open means none has been since). The phases of code delivery are not part of this workflow: none is required, and an open one that the list names is not a reason to stay.

The hand-off stands only after the human's last reply on the draft has been answered, or the human has said no more rounds are wanted.

After each human round, the intent check runs on the work as the round left it, before the human reads it again. This is a sub-step of the human rounds: it runs no build and changes no work.

1. Run the intent check (the intent step: its own agent, briefed as that step's Agent line says) with only the human's own words and the work as built, never the plan or any finding.
2. Post what it returns (`progress: true`, as the agent it names). "matches" goes on to the next round; "does not match" goes back to the build step and the gate, and the round is answered again with the work as it is then.

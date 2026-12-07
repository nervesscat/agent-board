A pass that only writes checks, after the build and before the gate, so the proof is not left to the author of the work alone.

Start a subagent briefed as this step's Agent line says (the Team agent it names, with that agent's `instructions` from `get_project`), the project's `instructions`, and the ticket's context (everything the claim step read: its instructions, the human's posts and replies, the decisions and their answers, the attachments), with {{if brief}}the brief{{else}}the ticket{{end}} as the spec of the work.
The change to {{if brief}}the brief{{else}}the ticket{{end}}:

- Its job is checks, not the work: for every point {{if brief}}the brief{{else}}the ticket{{end}} asks for, one check that reads the work against that point, in the form the point asks for. It changes no file of the work; a gap it finds goes back in its return, never fixed in this pass.
- Done when: every point has a named check, and the checks and their report are posted with the summary. Return: a table of point to the check that covers it, and any point it could not cover with the reason.
- A point that has no check is a return to the builder of the build step. A check that passes whatever the work says proves nothing: send it back.

Post its summary `as` the agent this step names (the Agent line). Post it with `progress: true`.

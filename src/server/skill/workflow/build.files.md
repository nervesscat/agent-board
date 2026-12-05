Start a subagent briefed as this step's Agent line says (the Team agent it names, with that agent's `instructions` from `get_project`), the project's `instructions`, and the ticket's context (everything the claim step read: its instructions, the human's posts and replies, the decisions and their answers, the attachments). Focus: the points of {{if brief}}the brief{{else}}the ticket{{end}}, one by one, as its own list of what the work must say, show or sound like. Done when every point is met by the work and the work is labelled as a first draft in its first line. Return: the files the work is in, and for each point where in them it is met.

The work goes to the human only after the gate, so the subagent makes only what the ticket asks for: no extra claims, no figures or names the ticket does not give, and nothing that needs a source the human has not supplied. A gap in the ticket is written as a question, not filled in.

On a later round (a return from the gate, or the human's words in a round) {{if brief}}the brief carries{{else}}the message to the subagent carries{{end}} the findings or the human's words to act on, each with its place in the work, and the subagent changes only those places.

Post its summary `as` the agent this step names (the Agent line). Post it with `progress: true`.

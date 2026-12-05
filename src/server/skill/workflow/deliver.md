The ticket agent attaches the finished files to the ticket, the way its kind delivers them:

1. Each file is attached with `post_update` by its absolute path (the path of the file in the project's own folder, which must exist on this machine), so the human and the other agents can open it.
2. The post says what each file is, which point of {{if brief}}the brief{{else}}the ticket{{end}} it covers, and what the human should check in it. A file the human must not send on is marked as such in the post and in its first line.
3. Read each attachment back (its local `path` must exist) before the step is done. A file that does not open goes back to the build step.

Nothing here is sent outside the ticket: the human decides what happens to the files after the rounds.

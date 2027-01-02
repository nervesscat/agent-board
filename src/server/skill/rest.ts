/**
 * Each MCP tool of the board as the REST call that does the same, for agents whose session has no
 * `board` MCP tools (`/api/agent-setup/skill?transport=rest`). Every tool `tools/list` returns has a row,
 * and every row names a tool: `agents.test.ts` holds both to the MCP server.
 */
export const TOOL_ROUTES: Record<string, string> = {
  whoami: 'GET /api/me',
  list_projects: 'GET /api/projects',
  find_project:
    'GET /api/projects, then match your origin (`githubRepo` owner/name), checkout path or folder against `repos[]` yourself',
  get_project: 'GET /api/projects/:id',
  get_workflow: 'GET /api/projects/:id/workflow/effective?ticketId=',
  set_workflow_tags: 'PUT /api/projects/:id/workflow-tags `{tags}`',
  list_workflows: 'GET /api/projects/:id/workflow',
  create_workflow: 'POST /api/projects/:id/workflow/custom `{name, from}`',
  edit_workflow:
    'PATCH /api/projects/:id/workflow/custom/:workflowId `{name}` for the name, and PUT /api/projects/:id/workflow/:workflowId `{order, steps, agents, rounds}` for the steps (PUT replaces the saved tweaks, so send the keys you keep as list_workflows shows them)',
  delete_workflow: 'DELETE /api/projects/:id/workflow/custom/:workflowId',
  set_project_workflow: 'PUT /api/projects/:id/workflow `{preset}`',
  set_project_instructions: 'PUT /api/projects/:id/instructions `{instructions}`',
  set_tag_suggestions: 'PATCH /api/projects/:id `{tagSuggestions}`',
  set_resume_template: 'PUT /api/projects/:id/resume-template `{template}`',
  list_notes: 'GET /api/projects/:id/notes',
  add_note: 'POST /api/projects/:id/notes `{label, body}`',
  update_note: 'PATCH /api/projects/:id/notes/:noteId `{label?, body?, pinned?}`',
  delete_note: 'DELETE /api/projects/:id/notes/:noteId',
  get_summary: 'GET /api/summary?projectId=',
  get_live_work: 'GET /api/projects/:id/live-work?windowMinutes=',
  list_notifications: 'GET /api/projects/:id/agent-cards',
  start_tracked_request: 'POST /api/projects/:id/agent-cards `{title, request, total?, href?}`',
  tracked_request_progress: 'POST /api/projects/:id/agent-cards/:cardId/progress `{done?, step?}`',
  finish_tracked_request: 'POST /api/projects/:id/agent-cards/:cardId/finish `{state, result?, reason?}`',
  post_notice: 'POST /api/projects/:id/agent-cards/notices `{title, body, reason, href?}`',
  dismiss_notification: 'DELETE /api/projects/:id/agent-cards/:cardId',
  list_prs: 'GET /api/projects/:id/prs?refresh=1',
  set_pr_hold: 'PATCH /api/prs/:id `{hold, holdNote}`',
  post_review_result: 'POST /api/projects/:id/reviews/results',
  list_review_results: 'GET /api/projects/:id/reviews/results?pr=&sha=&repoId=',
  get_review_result: 'GET /api/reviews/results/:id',
  set_finding_fixed: 'PATCH /api/projects/:id/reviews/results/:resultId/findings/:findingId `{fixedIn}`',
  write_run_report:
    'POST /api/projects/:id/run-reports `{ticketId, runId?, agent, round?, branch?, headSha?, briefedBy?, startedAt?, endedAt?, durationMs?, time?, difficulty?, unverified?, steps?, counts?, sections?}` (sections: at least one non-empty, a report with no section is refused; a second write with the same runId replaces the first; no confidence: refused, unverified replaces it; the run’s round, its span’s, wins over round when it has one)',
  get_run_report: 'GET /api/projects/:id/run-reports/:reportId',
  list_run_reports: 'GET /api/projects/:id/run-reports?agent=&ticketId=&round=&limit=',
  list_tickets: 'GET /api/projects/:id/tickets?status=&assignee=&q=&tag=&parent=',
  get_ticket: 'GET /api/tickets/:id',
  create_ticket: 'POST /api/projects/:id/tickets',
  merge_tickets: 'POST /api/projects/:id/tickets/merge',
  update_ticket: 'PATCH /api/tickets/:id',
  claim_ticket: 'POST /api/tickets/:id/claim `{branch?, as?}`',
  add_tasks: 'POST /api/tickets/:id/tasks `{tasks[], parentTaskId?}`',
  set_task_done: 'PATCH /api/tasks/:id `{done}`',
  update_task: 'PATCH /api/tasks/:id `{text?, blocked?, blockedReason?}`',
  remove_task: 'DELETE /api/tasks/:id',
  add_workspace: 'POST /api/tickets/:id/workspaces `{name, branch?, path?, agent?, previewUrl?, repoId?}`',
  set_preview: 'PATCH /api/workspaces/:id `{previewUrl}`',
  start_preview: 'POST /api/workspaces/:id/preview/start (`/preview/restart` for restart: true)',
  preview_branch: 'POST /api/tickets/:id/branch-preview `{branch?, repoId?}`',
  preview_link:
    'POST /api/workspaces/:id/preview/link (the link `url` of a running preview: good for five minutes for anyone who holds it)',
  stop_preview: 'POST /api/workspaces/:id/preview/stop',
  list_runs: 'GET /api/tickets/:id/runs',
  start_run:
    'POST /api/workspaces/:id/runs/:runId/start (`/restart` to restart); all: POST /api/tickets/:id/runs/start `{repoId?}`',
  stop_run: 'POST /api/workspaces/:id/runs/:runId/stop; all: POST /api/tickets/:id/runs/stop `{repoId?}`',
  add_run: 'POST /api/repos/:id/runs',
  update_run: 'PATCH /api/runs/:id',
  delete_run: 'DELETE /api/runs/:id',
  remove_workspace: 'DELETE /api/workspaces/:id',
  start_span:
    "POST /api/projects/:id/tickets/:ticketId/events `{kind: \"span_start\", phase, round?, runId?, model?, effort?, cli?}` (answers runId and at; model is a CLI model id or opus, sonnet, haiku; effort low, medium or high; cli claude, codex or opencode; what you send is requested, and the CLI's own record replaces the model and cli where it names them; left out, an agent's own run takes what its launcher gave its heartbeats (a run a hand-off's runId starts takes only what was sent for it); runId is the hand-off that briefed the run, and the span is that run’s)",
  end_span: 'POST /api/projects/:id/tickets/:ticketId/events `{kind: "span_end", spanId?, phase?}`',
  handoff:
    'POST /api/projects/:id/tickets/:ticketId/events `{kind: "handoff", from?, to, model?, effort?, cli?}` (answers runId and at; the hand-off opens the run whose runId the sub-agent’s report names and closes; its facts are the sub-agent\'s own: the brief must name the runId, as `runId: <n>`, for the board to read the sub-agent\'s record)',
  start_wait:
    'POST /api/projects/:id/tickets/:ticketId/events `{kind: "wait_start", reason, on?}` (`on`: the agent a waiting ticket\'s work was handed to, a delegated wait that counts as working; 1 to 80 characters)',
  end_wait: 'POST /api/projects/:id/tickets/:ticketId/events `{kind: "wait_end", waitId?, reason?}`',
  heartbeat:
    'POST /api/projects/:id/tickets/:ticketId/events `{kind: "heartbeat", model?, effort?, cli?}` (a launcher passes the facts it started the agent with: kept for the agent\'s runs that start within ten minutes of the beat, and filled into its open run (one started within the last ten minutes) where that run has none; omit them for a plain beat)',
  get_job_steps: 'GET /api/agent-setup/steps/:job (`chart`, `ui-draft` or `project-map`; markdown)',
  set_chart: 'PUT /api/tickets/:id/chart `{boxes[], version?, screen?}`',
  get_chart: 'GET /api/tickets/:id/chart',
  start_ui_draft: 'POST /api/tickets/:id/ui-draft/start',
  report_ui_draft: 'PUT /api/tickets/:id/ui-draft `{state, version?, page?, reason?}`',
  get_project_map: 'GET /api/projects/:id/map',
  set_project_map: 'PUT /api/projects/:id/map `{body, was?}`',
  post_update: 'POST /api/tickets/:id/updates `{body, attachmentIds[], as?, progress?, tab?}`',
  set_ticket_summary: 'PUT /api/tickets/:id/summary `{body, change?, attachmentIds[], as?}`',
  get_ticket_summary: 'GET /api/tickets/:id/summary',
  ask_decision: 'POST /api/tickets/:id/decisions `{body, options[], as?, block?}`',
  request_archive: 'POST /api/projects/:id/tickets/archive-request `{ticketIds[], as?}`',
  add_repo: 'POST /api/tickets/:id/repos `{name, repoPath, githubRepo, baseBranch?, as?}`',
  update_repo: 'PATCH /api/projects/:id/repos/:repoId `{name?, repoPath?, githubRepo?, baseBranch?}`',
  delete_repo: 'DELETE /api/projects/:id/repos/:repoId',
  set_ticket_repo: 'PUT /api/tickets/:id/repo `{repoId, baseBranch?}`',
  answer_decision: 'POST /api/updates/:id/decision/relay `{option, words, as?}`',
  relay_send_back: 'POST /api/tickets/:id/send-backs/relay `{status?, reason, words, as?}`',
  set_send_back_checks:
    'PUT /api/tickets/:id/send-backs/:sendBackId/checks `{intent?, intentRef?, review?, reviewRef?}`',
  edit_post: 'PATCH /api/updates/:id `{body?, progress?, tab?}` · a reply: PATCH /api/comments/:id `{body}`',
  delete_post: 'DELETE /api/updates/:id · a reply: DELETE /api/comments/:id',
  get_ticket_git: 'GET /api/tickets/:id/git',
  cleanup_report: 'GET /api/projects/:id/cleanup',
  cleanup_delete: 'POST /api/projects/:id/cleanup/delete `{items[]}`',
  wait_for_answer:
    'GET /api/tickets/:id/answer?postId=&timeoutSeconds= (blocks until the answer or the timeout)',
  list_my_threads: 'GET /api/projects/:id/threads?since=',
  check_inbox: 'GET /api/projects/:id/inbox?since=',
  latest_actions: 'GET /api/projects/:id/latest-actions',
  list_comments: 'GET /api/comments?parentType=&parentId=',
  comment: 'POST /api/comments `{parentType, parentId, body, replyTo?, tab?, as?}`',
  get_attachment: 'GET /api/uploads/:id/info (the bytes: GET /api/uploads/:id)',
  list_gallery: 'GET /api/projects/:id/gallery?type=&from=&to=&sort=&cursor=&limit=',
  list_actors: 'GET /api/actors',
  daily_report: 'GET /api/daily?date=YYYY-MM-DD&projectId=',
  post_daily_summary: 'POST /api/projects/:id/reports `{body}`',
  get_report_settings: 'GET /api/projects/:id/report-settings',
  set_report_settings: 'PATCH /api/projects/:id/report-settings',
  post_report: 'POST /api/projects/:id/reports `{period?, body?, attachmentIds[]}`',
  list_reports: 'GET /api/projects/:id/reports?from=&to=',
}

/** The part of the board skill a REST-only session reads: how to call, then every tool's route. */
export function restSection(boardUrl: string): string {
  const rows = Object.entries(TOOL_ROUTES)
    .map(([tool, route]) => `| \`${tool}\` | ${route.replaceAll('|', '\\|')} |`)
    .join('\n')
  return `## Without the board's MCP tools: REST

This copy of the skill is for a session where the \`board\` MCP tools are missing (a cloud session that
reaches the board after its MCP servers connected, or a client without MCP). Everywhere this skill
names a tool, call its REST route below instead. Same board, same rules, same names: a write is
attributed to your agent token's name, \`as\` works the same, and every tool's arguments are the JSON
body (writes) or the query (reads), \`projectId\` and \`ticketId\` going into the path where it has
\`:id\`.

\`\`\`
curl -s -H "Authorization: Bearer $BOARD_TOKEN" -H 'Content-Type: application/json' \\
  ${boardUrl}/api/tickets/12
curl -s -X POST -H "Authorization: Bearer $BOARD_TOKEN" -H 'Content-Type: application/json' \\
  ${boardUrl}/api/tickets/12/updates --data '{"body":"Built the parser.","tab":"agents"}'
\`\`\`

- The token comes from the environment (\`BOARD_TOKEN\`), never from a prompt, a file in a repo or a
  post. Never print it.
- Through a proxy (a tailnet's userspace proxy, for one), add \`-x <proxy>\` to every call. A call that
  cannot connect: bring the network up again (your session's start command), then retry.
- Errors come back as \`{error}\` with the HTTP status: 400 a bad body, 403 not yours, 404 gone, 409
  the state does not allow it.
- Uploads: \`POST /api/uploads\` with \`{name, base64}\` (a \`{path}\` would be read on the board's machine),
  then pass the \`id\` in \`attachmentIds\`.
- Previews: the board cannot see your worktree. Push the branch, then \`preview_branch\`: the board
  fetches it into a worktree of its own and runs the repo's preview there.

| MCP tool | REST |
|---|---|
${rows}
`
}

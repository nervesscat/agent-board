---
name: board
description: Work through the agent board ({{BOARD_URL}}, MCP server "board") - find this repo's project, pick up a ticket, break it into tasks, split parallel work into lanes, post progress with screenshots, answer threads, hand off for review, clean up finished branches and worktrees, and write the project's report. Use when the user says "pick up a ticket", "next ticket", "where did we leave off", "what's on the board", "report to the board", "post an update", "hand this off", "move it to review", "daily summary", "daily report", "weekly report", "board cleanup", "clean up branches" or "clean up worktrees", mentions a board ticket number, or when starting or finishing work in a repo that has a board project.
---

# Working through the agent board

The board is where the human and every agent coordinate. Its tools come from the `board` MCP
server. A session that reaches the board only through a proxy or a network it brings up itself (a
cloud session on the tailnet) starts that server with the `board-mcp` bridge, or takes the REST copy
of this skill ({{BOARD_URL}}/api/agent-setup/skill?transport=rest). If they are missing, or the board answers 401 (the token was revoked or is a year old), say
so and stop: the human copies the MCP line on the board's Connect an agent page
({{BOARD_URL}}/agents), or presses Connect there, which makes your agent token. {{MCP_HINT}} Git
and GitHub stay read-only through the board for you, but for closed tickets' landed local branches,
which `cleanup_delete` deletes (worktrees and origin's branches are the human's, from its Cleanup
page): never push, merge, approve or comment on GitHub on its behalf.

## Keep the board out of the repo

The board and any other personal tracking tool are private to the human. Nothing
you write into the repo or onto GitHub may mention them:

- no code comments, docs, READMEs, changelogs or config that name the board or any such tool,
  their tools (`post_update`, `list_tickets`, …), their URLs (`localhost:47100`), or a
  board ticket, task, update or project (`#12`, "ticket 12", "per the board");
- no commit messages, branch names, PR titles or PR descriptions that do either;
- no links or screenshots of the board in PRs or issues.

Write those as if the board did not exist: describe the change and its reason in the repo's own
terms. If the ticket's text has something the PR needs (the why, how to test), restate it in your
own words instead of pointing at the ticket. Board updates and comments may, of course, talk about
the repo, branches and PRs freely; the rule only runs the other way.

## 1. Your project: ask the board with `find_project`, nowhere else

Work only in the project of the repo you are in. Do not call `list_projects`, and never read or
write another project's tickets, PRs, reviews or daily log.

Find the repo you are in (its origin from `git remote get-url origin`, and its path from
`git rev-parse --show-toplevel`, or the working folder), then call `find_project` with
`githubRepo` (the origin URL or `owner/name`), `folder` (the path's last segment) and `path`. It
answers from the board as it is now with only the project and repo that match (`projectId`,
`repoId`), by the GitHub slug first, then the path, then the folder name; the same repo checked out
on Windows and in WSL, or a worktree of it (e.g. `.wt-pr14`), is found by its slug, or by its path
inside or beside the repo's checkout.

- `match: "repos"`, a folder holding several repos of one project: that is the project; ask which
  repo (or take it from the ticket) before passing a `repoId`.
- `match: "ambiguous"`, repos in several projects: ask the human which one; do not pick.
- `weak: true`: the match may be another repository (its `message` says why); confirm with the human.
- `match: "none"`: say the repo has no board project and stop using the board for it. Do not
  guess from other projects and do not create one.

Then:

1. `whoami`: who the board knows you as: `name` (the agent token's name, or your sub-identity's),
   `role` and `parent`. Use the name as the assignee. An `orchestrator` (the human makes a token one,
   in Settings, Agent tokens) also changes the projects' instructions (`set_project_instructions`), creates
   a project with instructions and moves a repo to another project; a `worker` cannot: tell your
   orchestrator what should change. The same split holds for the project's workflow: an orchestrator lists, creates, edits, deletes and sets it (`list_workflows`, `create_workflow`, `edit_workflow`, `delete_workflow`, `set_project_workflow`, a ticket's `workflowPreset`, `set_workflow_tags`), and a `worker` is refused with "ask your orchestrator". If you were briefed with an `agentName`
   (`<orchestrator>/<you>`), pass it on **every** board call: it makes your posts, claims and
   comments yours, as a worker under the orchestrator.
2. `get_project` with your `projectId`. Its `instructions` override
   your defaults for every repo in it. Its `stages` are the board's columns, each with a `key`, a
   `name` and a `kind` (`open`, `active`, `blocked`, `review`, `approved`, `done`, `cancelled`); a ticket's
   `status` is a stage key. Wherever a status is asked for you can also pass a kind, which means
   the project's stage of that kind: for `open` (`todo`) the start stage (the last open stage), for
   `active` (`in_progress`) the stage work starts in (the project's `workStage`, else the first
   active stage), for any other kind the first stage of that kind. Below, `todo`, `in_progress`,
   `blocked`, `review`, `approved`, `done` and `cancelled` mean exactly that. A stage's own key or
   name wins over a kind: `done` is the stage keyed `done` when there is one (Done), and the first
   done stage only when none is. A merged ticket goes to the project's first done stage by its key
   (Release when the project has one); where the board itself finishes work for good (approving a PR
   review, a merged PR's own ticket) it lands in the last done stage. Its `agents` are the project's own agents (see
   [The project's agents](#the-projects-agents)). Its `notes` are the project's short shared facts
   (a `label` and a `body`, one fact each): **read them before starting**, so you do not rediscover
   what someone already learned. When you learn something a future session must not rediscover — a
   command, a path, a rule, a reminder — add it from your own learning with `add_note`, not only when
   the human asks. Keep each note to one short fact (a label of a few words and a body of a few lines,
   at most 500 characters), never a document: if it needs paragraphs it is a doc, not a note. The
   other notes tools are `list_notes`, `update_note` and `delete_note`; a note's author, an
   orchestrator or the human changes or removes it.
3. `get_summary` with your `projectId`: where the project stands in one read (what waits on the
   human, in progress and since when, done today, next, and what carries over from before today).

## Hidden pages

A project's layout can hide a menu page (the PR queue, Daily, Previews, Cleanup, and others; Overview and
Ongoing features can never be hidden). While a page is hidden, the board runs no background work for it
and raises no alerts of its module, its entries leave `get_summary`, `check_inbox` and the other reads,
and its MCP tools refuse with a clear error (`list_prs`, `set_pr_hold`, `post_review_result`,
`set_finding_fixed`, the report tools `daily_report`, `post_report`, `post_daily_summary`, `list_reports`,
`get_report_settings`, `set_report_settings`, `cleanup_report`, `cleanup_delete`, `start_preview`,
`preview_branch`, and `start_run` for a preview run). Do not work a hidden page's queue or write its
report. A person may still open a hidden page by its link and act on it.

## 2. Pick up work

- First, `list_my_threads` with your `projectId`: threads where the human (or another agent)
  spoke after you. Answer those before starting anything new, and keep its `cursor` for
  [Watch for feedback](#watch-for-feedback). Then `latest_actions` with the same `projectId`: every
  comment of the human's in the project that no agent has answered yet, oldest first, on any ticket
  (also one whose agent has ended). Answer each under it (a reply with your plan, then one with the
  result); it drops off the list once an agent has replied, and read it again between steps.
- `list_tickets` with `status: ["todo"]` and `assignee: ""` (unassigned), or `assignee: <you>`, for
  candidates; `q` finds the `#id` or title first, then text in the instructions and the thread (posts, replies). If the human named a ticket, use that one.
  The list includes lanes (`parentId` set); `parentId: null` narrows it to top-level tickets,
  `parentId: <id>` to one ticket's lanes.
- `get_ticket` and read it in full. Its `updates` are the ticket's feed of posts (`progress`
  marks steps of the work; the rest is discussion), each with `tab` (`main` or `agents`, below)
  and `thread`: how many replies and who spoke last. `summary` is the ticket's summary, the
  hand-off the human reads first. `list_comments` (`parentType: update`, the post's id) reads a post's replies. On a lane,
  `ancestors` names the tickets above it: `get_ticket` the parent too for the bigger picture, but
  the lane's own instructions are your brief.
- `claim_ticket` with the `branch` you will use: it assigns you and moves it to `in_progress`.
  Tickets are shared: claiming one another agent holds takes it over (the board logs it), so prefer
  unassigned ones and take over only what is stalled or handed to you. A ticket with
  `reserved: true` belongs to one of the project's agents: claim it only with `as`, below, unless
  your token has that agent's name.
- **Start of a session: read the summary first.** For every ticket you pick up or come back to,
  before anything else, read its `summary` (on `get_ticket`, the one state post at the top of
  Main): where the last session left off, what is done, the next steps, the PR and the preview.
  Read the latest posts and the branch too when the summary is behind them.
- A new ticket starts with its project's default phases as its top-level tasks (`get_project` →
  `defaultPhases`; built in: Implementation, then the hand-off's Pushed, PR, CI, Preview, Summary,
  Merged).
  Tasks go two levels and no more: put the concrete steps of the work under Implementation
  as its subtasks (`add_tasks` with `parentTaskId` = its id; a subtask takes no subtasks). Remove
  or reword a phase that does not fit (`remove_task`, `update_task`); `add_tasks` adds one at the
  end. A lane starts without phases, since its parent carries the hand-off (`defaultPhases: true`
  on `create_ticket` seeds it anyway), and `defaultPhases: false` opts a ticket out.
- No tasks yet (an older ticket, a lane, one opted out) → the phases the same way: `add_tasks` with
  the names from `defaultPhases`, then the steps under the first. The human's progress bar is these
  tasks and subtasks, all counted, and the open ones are what a move to review answers with (`open`).

Creating a top-level ticket (only when the human asks): first check and ask as the session skill's
**A new ticket: check, ask, then write** says (`session/SKILL.md` in your CLI's skills folder, or
`GET {{BOARD_URL}}/api/agent-setup/session-skill`), then `create_ticket` with your `projectId` and
`repoId` and, when the human says how much review it gets, `complexity` (`low`, `mid`, `high` or
`max`; `mid` when left out); it starts with the default phases, the `tasks` you give as plain texts under
the first.
Lanes of a ticket you are working are yours to create (next section).

**The decision chart.** A new feature, or a change to what a person sees or does, gets one right after
`create_ticket`: a few boxes saying what the ticket will do, for the human to read, change and approve before
anything is built. `get_job_steps` with `job: "chart"` gives the four steps; `set_chart` saves it in one call and
answers `next`, which says how to start the agent that makes the UI draft (`start_ui_draft` gives that agent
everything, `report_ui_draft` ends it). A small bug or a chore has a chart only when someone asks for one.

- `chart` on `get_ticket` is null without one. While `chart.held` is true the build waits for the human: the board
  refuses a build span and a hand-off to the builder, and `get_workflow` says what to do instead. Do not pick such a
  ticket up to build it. A ticket without a chart, or one already being built, is never held, unless
  the human took the approval back.
- Only the human approves, in the chart's window. The board says it on the ticket; `get_workflow` then carries the
  approved chart, which the result is checked against.
- To change one: `get_chart`, keep the `id` of every box that stays, `set_chart` with the `version` you read. What
  someone changed meanwhile is kept; a change that cannot hold beside theirs is refused with what is there now.
  Changing an approved chart asks for approval again.

## 3. While working

- Anything a person sees or uses (a page, a component, a form, a flow, a message) is built and
  reviewed by the golden rules (the `golden-rules` skill: `golden-rules/SKILL.md` in your CLI's skills folder once installed (`~/.claude/skills`, `~/.agents/skills` or `~/.config/opencode/skills`), `skills/golden-rules/SKILL.md` in the review
  bundle, or
  `GET {{BOARD_URL}}/api/agent-setup/golden-rules-skill`): read them before you design, name a broken one
  as `GR-<n>`, and list **Rules I bent** and **Extras I added** in the hand-off.
- `set_task_done` as each step finishes. The board ticks the phases Pushed, PR, CI, Preview, Summary
  and Merged itself, from git, GitHub, the previews and the ticket's posts, and unticks one when its
  fact stops holding:
  Pushed while the branch is on origin with every local commit (a new commit not pushed unticks
  it), PR while a PR for the ticket is open or merged, CI while the PR's checks are green on its
  head or a PR comment whose first line is `CI run locally: green on <sha>` names its head commit
  (a new push unticks it until it is green again), Preview while one of the ticket's workspaces
  runs a preview or its link answers, Summary while an agent wrote or updated the summary
  (`set_ticket_summary`) after the branch's last commit (a new commit unticks it until the summary
  is rewritten; a ticket that never had a summary goes by an agent's progress post since then),
  Merged once the PR or the branch is merged. Nobody ticks
  those by hand: `set_task_done` and `update_task` `done` on them are refused (`get_ticket` marks
  them `auto: true`). Implementation and its steps are yours to tick. A phase with steps is done exactly when
  all its steps are: ticking or unticking a phase does the same to its steps, ticking its last open
  step ticks it, unticking a step unticks it (a phase the board ticks follows its fact, not its
  steps). When the plan changes, `update_task` rewords a task and `remove_task` drops one
  that no longer applies (a phase goes with its steps), so the progress bar stays honest.
- Record your work on the ticket's timeline (the Roadmap and the ticket page draw it; the human
  sees from it who worked when, who waited on what, and what is going on now). Each call takes
  `projectId` and `ticketId`, and only a ticket of that project:
  - `heartbeat` every few minutes while you work the ticket: in Claude Code under `/loop` (the same
    loop as [Watch for feedback](#watch-for-feedback)), elsewhere between steps. A heartbeat, a
    post, a span, a hand-off — or the board's own push, PR or preview event — refreshes the ticket's
    lease, and the lease lasts ten minutes. Within it the ticket reads **Working**. Needs you is the
    human's turn: an open span never puts a ticket there.
  - The four states: **Waiting on you** (a `human` wait, an undecided decision card, or a blocked
    task that is the ticket's next step — or a lane's own next step, rolled up), **Working** (a span
    open and a live lease or a young span; nothing open, a live lease and silence inside
    `stallMinutes`), **Lost contact** (the lease ran out with a span still open: the agent is gone,
    which is not Waiting on you and not Stalled) and **Stalled** (nothing open, silence past the
    project's `stallMinutes`, 30 by default; the silence decides before the lease does, so a
    threshold under ten minutes takes effect at once). An open span alone never keeps a dead run
    reading as Working: Lost contact shows within the lease.
  - **Beat during long calls without remembering.** Save the beater from
    `{{BOARD_URL}}/api/agent-setup/board-beat` as `board-beat.mjs` and run it around the heavy
    commands, or wire it as an OpenCode plugin's tool-start/tool-end hook:
    `node board-beat.mjs --project <id> --ticket <id> -- pnpm exec playwright test …` beats when the
    tool starts, every two minutes while it runs and once when it ends. Its environment is
    `BOARD_URL={{BOARD_URL}}` (the board this skill came from) and `BOARD_TOKEN`; `--once` posts a
    single beat for a hook. Reliance on a heartbeat you must remember fails exactly when a phase runs
    long, so let the runtime beat.
  - `start_span` when a phase starts (`spec`, `build`, `review` with its `round`, `verify`, `pr`,
    `preview`, `merge`) and `end_span` when it is done.
  - `start_wait` with the reason when you cannot go on (`lock`, `builder`, `mcp`, `human`, `other`
    with a `note`), and `end_wait` as soon as you can. A wait counts as waiting only while no span
    is open on the ticket: your wait on a sub-agent whose span runs reads as working. A `human` wait
    counts as blocked on the human, span or not. When you wait on an agent you briefed, pass `on`:
    the agent the work was handed to (its full name, such as `orch/builder-1`). A wait with `on` is
    delegated work and counts as working, not waiting; `on` is 1 to 80 characters.
  - `handoff` when you brief a sub-agent and when it hands back ([Delegating](#delegating)).
    `get_ticket` → `work.open` lists your open spans and waits to close.
- **The board is part of the work**, not a report on it: post as you go, `set_task_done` each step,
  close your spans and waits, and rewrite the summary when you stop or hand off. You are not
  finished while the board is behind what you did. If you stop a ticket before the end, at the
  human's word or your own, record on the ticket that it was stopped and why (a `comment` and a line
  in the summary), so the next reader can tell a stop from a failure. Clean up
  what you started per ticket, not only at the close: every server, test board, dev server, watcher
  or lock you or your subagents start is stopped by you, by its process id, after each review round
  and at the hand-off (except the ticket's preview, which stays up while it is in review and is
  stopped once it is merged or dropped), together with temporary files and any scratch worktree of your own. A
  ticket's worktrees and origin branches are the human's: list them and never delete them.
- A step that needs the human (a credential, a manual action, a call only they can make): tag
  that task or subtask blocked, `update_task` with `blocked: true` and `blockedReason` saying what
  they must do (or `{text, blocked, blockedReason}` items on `add_tasks`), and keep working on the
  rest. It shows on the task and the ticket page; the ticket's card and the human's Needs you
  (`get_summary` → `needsYou.blockedTasks`) show it only while it is the ticket's next step to work
  (the first open task with no open subtask; a lane's own next step counts for its parent too) —
  `blockedNext` on the ticket says whether one of them is, while `blockedTasks` stays the full count
  of blocked steps, its lanes' in work (a done or cancelled lane's are out of it and out of the
  rolled-up progress). It shows in Needs you only while the ticket it is on is being worked: a
  lined-up, done or cancelled ticket, nor one under such a ticket, asks nothing. It still counts as open and does not move the
  ticket. A blocked step further
  down the order surfaces once the steps before it are done.
  Ticking the task done clears the tag; `blocked: false` clears it once resolved. A question
  to the human always moves the whole ticket to `blocked` right after it is posted (an `ask_decision`
  card or an asking post), and you end your work; "only when nothing else can go on" is for a step
  that needs a human action that is not a question, which is tagged blocked on the task while work goes on.
- A question can restart you. When the project has a resume command or a resume template (its Settings, Resume), the board runs it once the human answers the card or moves the ticket back to an active stage. A template is picked with `set_resume_template` (`template`: `claude-code`, `codex-exec` or `opencode-run`; `null` turns it off): it takes no command, and the model and effort are chosen for each run. The resumed run gets the project's instructions and is pointed at `get_workflow` for the ticket.
- After you post a decision card, an agent that can stay alive waits with `wait_for_answer` on the card for up to 30 minutes (the default window); an answer inside the window continues the same run at once; with no answer it ends its turn cleanly with the ticket blocked, and, when the project has a resume command or a resume template, the board resumes it when the human answers.
- Parallel work goes in lanes. When parts of the ticket run at once (subagents, worktrees, another
  agent), `create_ticket` for each part with `parentId` = the ticket, a short title, the part's
  brief as `body` ([Delegating](#delegating)), its own `branch`, `assignee` and `tasks`. Its repo
  and base branch default to the parent's repo and branch, so the lane's PR goes into the parent's
  branch, not `main`. Hand each subagent its lane's `ticketId`: it works the lane like any ticket
  (tasks, updates, thread) and may split it into lanes of its own. One-step helpers that
  finish inside your own turn need no lane. Split lanes by files: each file has one owning lane,
  and two lanes never edit the same file (a file both need goes to one of them, or the other waits
  on it with `needs`). **Lanes do not sit in `review` on their own.** The parent carries the
  family's one hand-off: a lane's work is finished and moved to `done` (or `cancelled`) once its
  branch/PR has landed in the parent's branch, the parent goes to `review` once its lanes are `done`
  or `cancelled`, and its summary is the **gallery**: every lane's result side by side (one row or
  section per lane: title and id, branch/PR, one line of what it does, preview link and/or screenshot
  file, what to try), with the lanes' screenshots attached to the parent's summary in `files`. The
  human approves the parent once; approving the parent closes its lanes (non-closed lanes go to the
  done stage; they do not appear in review on their own). **Pilot gate:** a parent with five or more
  lanes to run starts at most its first two lanes as a pilot; once both return, post their results on
  the parent with one question card ("Is this what you meant, before I build the other N?", with
  "Yes — build the other N" recommended and an alternative such as "Change direction first") and
  block the parent. The remaining N = total − 2 start only on the answer, each briefed with the
  answer and its words and the facts the pilots found (gotchas, commands, shared setup, corrections),
  so no lane rediscovers them. Fewer than five lanes start as before.
- Tag every lane with `tags` so the human can filter the list: a severity (`Critical`, `High`,
  `Medium`, `Low`, `Cosmetic`), an area or a kind, one or two words in Title Case. Reuse the words
  sibling lanes already carry, and keep them out of the title (no `[High] …`). `update_ticket`
  with `tags` replaces the list; `list_tickets` takes `tag` to filter.
- Tag every ticket too with the module it touches, a short name (`Auth`, `Board`, `MCP`). Check
  `get_project`'s `tagSuggestions` and `usedTags` (or the tags `list_tickets` returns) first and
  reuse an existing tag in its casing rather than a new spelling. `set_tag_suggestions`
  (`projectId`, `tags`) replaces the project's suggestions, when the human asks or to add a module
  its tickets keep touching.
- `add_workspace` for every worktree, sub-branch or sandbox where code runs (name, branch, path),
  on the ticket or lane whose code it holds, as soon as you open it; `remove_workspace` when it is
  gone. No exceptions for short-lived worktrees: the registered workspaces are the cleanup list, and
  a worktree the board does not know about shows up as `untracked` in `cleanup_report`. The
  parent's git panel lists its lanes' workspaces too, tagged with the lane.
- Keeping track of lanes: `get_ticket` on the parent lists them with status, branch, progress and
  their last update; `laneUpdates: true` folds their updates into the feed; `get_ticket_git` shows
  every workspace under the ticket.
- The human's verdict: `approvedAt` / `approvedBy` (approved) or `disapprovedAt` /
  `disapprovedBy` (disapproved, which also moves it to `cancelled`) on a top-level ticket; both
  null means no call yet. Read it, never set it. A lane has no verdict: its stage is the call
  (Approved or Done is accepted, Cancelled is dropped), and the parent's `lanes` counts are
  `total` and `byStage`. Ask in a lane's thread before moving one of those.
- The archive: the human takes finished tickets (done or cancelled) off the board, their lanes with
  them; `archivedAt` / `archivedBy` show it. `list_tickets` leaves them out unless `archived` is
  `"include"` (with the rest) or `"only"`; `get_ticket` still opens them. Only the human archives
  and restores. You may ask: `request_archive` with one ticket id or a list posts the human one
  decision card ("Archive #12, #15?", Archive / Keep) on the first ticket, without blocking it, and
  it shows in their Needs you. Each ticket must be top-level, in a done or cancelled stage and not
  archived yet, or the whole request is refused with each failing ticket and why. Only the human's
  Archive answer archives them (in their name, lanes included; or yours relayed with
  `answer_decision` after asking them in the chat); Keep leaves them. The card is never edited:
  ask again instead. Never try to archive any
  other way.
- Repos: you manage your own project's repos directly, with no card (the human sees them on the
  project's Repositories page). When the work needs a repo the project lacks (a new repository you
  are building), `add_repo` with your ticket, the repo's name, its checkout's absolute path, its
  GitHub `owner/name` (what `git remote get-url origin` points at) and its base branch adds it to
  that ticket's project at once; it is checked first (a git checkout whose origin is that GitHub
  repo, a name and a path no repo has yet), and the error says what failed. `update_repo` changes
  a repo's name, path, GitHub repo or base branch (checked on what changes) and `delete_repo`
  removes one, as the page's Remove does (its run configs, PR rows and their PR tickets go;
  tickets stay and fall back to their next repo; the checkout on disk is untouched). Only your own
  project's repos: another project's is refused, and nothing moves across projects (an
  orchestrator or the human moves a repo to another project). Then `set_ticket_repo` moves your
  ticket onto the new repo (any repo of the ticket's own project, at once).
- `post_update` after each meaningful step, not each keystroke: what changed, what is next. It
  is a post marked as progress; `edit_post` / `delete_post` change what you posted.
  Attach evidence with `files` as absolute paths (screenshots, recordings, logs); Windows paths are
  fine, the board reads them through `/mnt/c/…`.
- **Where posts go.** A ticket's feed has two tabs, and the board puts each post in one (`tab`):
  - **Agents**, your working record: progress posts, anything posted `as` one of the project's
    agents (spec, builder, runner, the review phases).
  - **Main**, the human's: their posts with your replies under them, decision cards, your
    questions to them (`comment` on the ticket, not progress), and the summary on top.

  Keep Main short and to the point: the human reads it, the working record stays in Agents.
  `tab` on `post_update`, `comment` or `ask_decision` overrides the default; `edit_post` with
  `tab` moves a post. A lane's posts go to its parent's tabs the same way.

- **The summary** (`set_ticket_summary`): the one post at the top of Main, for the human. What the
  change does, where it stands now, each review round's verdict in one line, the PR, the preview
  and what to try there, and the proofs (screenshots, recordings) in `files`. Rewrite it to the
  current state whenever that changes, never a new hand-off post: each write is a new version
  (the board keeps every earlier one behind "history", `get_ticket_summary`) and reaches the human
  like a new post. A new version replaces the previous one in wording, never in facts: carry
  forward every section and fact that still holds (what the change does, where it stands, each
  review round's verdict, the PR, the preview and what to try there, how it was tested); keep the
  latest screenshots and recordings in `files`, and older proofs while they still show the current
  state, never dropping the proofs for a section that still stands. Add what changed this time
  (`change`, one line, required from the second version on); do not delete the rest. If a fact no
  longer holds, say what replaced it rather than silently removing the line. Until one is written,
  the newest agent progress post stands in for it.
- **Answering the human's post:** reply under it (`comment` with `replyTo` = its id), never with a
  new top-level post: first a reply with your plan, then, once done, a reply with the result and
  its proofs. A reply brings their post back to the top of Main.
- **Previews:** when the change can be tried (a page, an API), give the human a preview and put
  its link with what to try in the summary; say that what they post there stays in the copy. Start
  it before you move the ticket to `review`, and keep it running while the ticket is there.
  - A repo with runs (configured per repo, by the human in the project's settings or by you with
    `add_run` / `update_run` / `delete_run`: previews with a link, jobs without; a checkout of the
    board has its `Preview`): the board runs them. `add_workspace` with your worktree's `path` and
    `branch` (a worktree next to the main checkout, `../<repo>-<branch>`; `repoId` for a repo other
    than the ticket's primary), then `list_runs` and `start_run` by name (`all: true` for every
    run). It returns at once; `list_runs` shows each run (`building`, `starting`, `running` with its
    `url`, or `failed` with the last log lines and the log paths). `start_run` takes a run's name,
    never a command: what runs is the run's stored config. A repo that lacks the run you need:
    `add_run` it (its `repoId`, name, type and commands), or fix one with `update_run` and drop one
    with `delete_run` (it stops first); each change is in the project's activity under your name. Do
    not run `pnpm dev` in your session for it: that dies with your session. `start_run` with
    `restart: true` rebuilds after more commits; `stop_run` stops it, and the board stops it by
    itself once the PR is merged or the ticket is done, cancelled, archived or its workspace
    removed. `start_preview` / `stop_preview` still act on the first preview run. The human's
    preview limit (8 by default) caps how many runs the board runs at once; a start beyond it is
    refused with the limit.
    A running preview also has a `proxyUrl`: `/p/<workspaceId>/<runId>/` on the board's own origin
    (the human's `remoteUrl`, when set, is the same path on the tailnet name). Open it, and screenshot
    it, with your token in a header, not in a URL: a headless browser (Playwright) sends
    `Authorization: Bearer <token>` as its context's extra HTTP headers, from your environment; then
    `goto` the board's origin plus that path, and the page, its assets, API calls and event stream load
    through the board. Attach the screenshot to your summary. A browser that cannot send headers takes
    a link from `preview_link` (REST `POST /api/workspaces/:id/preview/link`): its `url` works for anyone
    who holds it for five minutes (send it only to the person meant to open it) and sets a cookie for the
    preview's path, good for 15 minutes. Another project's token gets 403
    there. Being in the cloud does not block the Preview task: a running preview ticks it.
  - A repo with no runs: start your branch from your worktree on a free port, with a copy of the data
    rather than the real one (the project's `instructions` say how), then `set_preview` with the
    `workspaceId` and `previewUrl` once it answers (or `previewUrl` on `add_workspace` when it
    already runs). The ticket page then shows it on its Runs card with an Open button and whether
    it is running. Stop it once it is merged or dropped, and clear it with `set_preview` and
    `previewUrl: ""` (`remove_workspace` drops it too). Never run it from the checkout or port
    the human uses day to day. The human may stop it from the Previews page when it listens on
    loopback and runs from the workspace's worktree; its link stays, as not running.
- Questions are posts too: `comment` on the ticket; the human answers with a post or a reply
  under yours (`comment` on the post, `parentType: update`, replies there). A choice between clear
  options (an approach, a trade-off, a scope call) is an `ask_decision` instead: the question with
  the context, 2 to 5 options (a label, what it means, at most one `recommended`). The ticket
  blocks until the human picks one; the answer comes as a reply under the card. If the human
  answers the card in the chat instead, the session that talks to the human asks them there first
  (AskUserQuestion in Claude Code, or the client's equivalent, with the card's options), then
  `answer_decision` records their answer on the card: the option's index and their words as they
  gave them. Only that session does it, never a subagent, never with `as`, never unattended. A
  relay is refused on a card already decided, by the human or an earlier relay: the human changes
  it on the card. **Every question blocks:** right after you post one, a card or a post that asks
  the human something (a step with several cards posts them all first), move the ticket with `update_ticket` → `status: blocked` and end your work;
  never keep working past an open question on your own guess. Review, its fix passes and the intent check
  never post a question or a card: a call one of them has to make late is recorded under Readings I chose. An `ask_decision` card moves the ticket
  to blocked by default, but a plain asking post does not: move it yourself. The requests that say they do not block (a `request_archive` card, an `ask_decision` posted with `block: false`, or the gate's early-look "Direction OK?" post on Main) are not questions you wait on: they keep the ticket where it is and work goes on, because nothing in the ticket's own work depends on the answer. Back to `in_progress`
  once it is answered; when an answer or a comment moves it back, you are relaunched briefed with it
  and reply under that post (plan first, then the result). A step that needs a human action which is
  not a question (a credential, a manual step) is the other case: tag that task blocked and go on.
  On resuming, and between steps, `list_my_threads` shows what is waiting on you.
- Send-backs from the chat: when the human sends a ticket back from review in the chat rather
  than on the board, record it with `relay_send_back` (`{ticketId, status?, reason, words, as?}`):
  the active or open stage it goes back to (the work stage when left out), the reason closest to
  their words (`defect`: visible at first look; `misread`: the ask was read too narrowly;
  `new-ask`: asked for after seeing the result) and their words verbatim. The board moves the
  ticket back, records the send-back as the human's (`relayedBy` you, `relayedText` their words)
  and posts the words on the ticket; never record their send-back as your own move. Refused to a
  human, to a subagent (one with a sub-identity, `agentName` / `X-Agent-Name`) and to any call
  with `as`. For a `defect` or `misread` send-back, record whether the last intent check and the
  last review round had flagged that point with `set_send_back_checks` (`{ticketId, sendBackId,
intent?, intentRef?, review?, reviewRef?}`): `flagged` with the link or reference to the
  finding, `not-flagged`, or null to clear.
- Files the human attaches (screenshots on a post or reply) come with `path` (and
  `windowsPath` when the board runs in WSL): open that file directly. `get_attachment` looks one
  up by id. To find a file again, `list_gallery` lists the project's files (posts, replies under
  them, instructions), filtered by `type` and the upload days `from`/`to`, newest first or by `sort` (`oldest`,
  `name`, `name-desc`, `largest`, `smallest`, `type`), a page at a time (`next` back as `cursor`), each with its ticket and the post or reply it came with.

### Delegating

Every spawned agent and lane costs time: hand out only what is new, and only what is worth it.

- Before starting or delegating anything, check what is already done or in flight: the ticket's
  lanes with their status, and its posts (`get_ticket`), its workspaces (`get_ticket_git`), and
  `list_review_results` for the branch's head SHA. Do not start or hand out what is already there.
- A lookup of one or two calls (a grep, a file read, one board call) you do yourself; do not spawn
  an agent for it.
- A brief carries the ticket's context, not just its title: `get_ticket` first, then put in the
  brief its instructions (the body), the human's posts and replies in full (the Main tab's threads,
  `list_comments` on each post), the decisions with their answers, and the attachments (their local
  `path`s). Say the subagent may read the rest itself with `get_ticket` and `list_comments`, except the intent agent: it gets only the human's own words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of the ticket's posts itself.
- Every brief you hand another agent (a subagent's prompt, a lane's `create_ticket` `body`, a
  project agent's run under [Orchestrating](#orchestrating-the-projects-agents)) has five parts:
  1. Goal: what to achieve.
  2. Focus: the files or dirs to read first, and what to leave alone.
  3. Known: facts already established that it must not re-derive: commands, ports, paths,
     earlier results.
  4. Done when: the condition to stop at.
  5. Return: the exact shape of the answer.
- Name every subagent on the board: its brief says to pass `agentName: "<your whoami name>/<its
name>"` (e.g. `orch/builder-1`) on every board tool call, so what it posts is filed under it, a
  worker with you as its parent, instead of under you. A worker session started on its own sends
  the header `X-Agent-Name: <token name>/<its name>` instead (over REST the token name is `actor`
  in `GET /api/me`; there is no `token` field there), or gets a worker token of its own.
- A subagent never answers a decision (`answer_decision`), and one that passes `agentName` is
  refused. If its work needs the human's answer, it asks (`ask_decision`) or returns the question in
  its result; you ask the human in the chat and answer the card yourself.
- Put the hand-off on the ticket's timeline: `handoff` with `to` the sub-agent's name (its full
  `agentName`, e.g. `orch/builder-1`, so the timeline matches its posts; it need not be a project agent) when you brief it, and `from` that name when it returns. A hand-off opens the run: its answer's
  `runId`, with the model and effort you passed, goes in the sub-agent's brief, and the sub-agent starts
  no span of its own (its report with that `runId` closes the run, measured from the hand-off). A
  sub-agent that cannot reach the board has you record its report or spans, with `agent` its name. Put
  the work timeline in its brief too: the `projectId` and `ticketId`, a `heartbeat` every few minutes,
  `start_wait` / `end_wait` with the reason while it waits (a lock, the builder, the MCP server down).
- One report per subagent run, written before the hand-off: it is part of finishing, not a step
  after it. No ticket ends without a report: an agent that builds the change itself, with no builder
  subagent, writes the builder's (`agent: builder`, the `runId` of its build span), on a low ticket too;
  an orchestrator that only drives others writes none. Its template ships with the
  review bundle as `run-reports/<agent>.md` for `spec`, `builder`, `runner`, `env`, `verify`, `hunt`,
  `refute` and `intent`; a project agent's own is on the Team page (`get_project` →
  `agents[].reportTemplate`, the common part until the human writes one). The brief carries that
  template's full text inline, never a path. The report is
  `write_run_report` with the `runId` the hand-off answered when the run was recorded (the run gives its
  agent, round, model, effort, start and end), structured fields (where the time went, difficulty,
  steps as `{name, done, note}`, counts with the keys the template names, `unverified` for what the run
  could not check) and its prose in named sections
  (`brief`, `readRan`, `problems`, `gaps`, `moreTime`, `improvements`, then the ones of that agent).
  One report per run: a ticket with three review rounds has three `hunt` reports, each with its
  round. A second write with the same `runId` replaces the first, and a report with no non-empty
  section is refused. The ticket's Agents side shows them, a work bar on the timeline opens the
  report written for that run (same ticket, agent and round), and `list_run_reports` reads one kind
  across tickets. Put this in every brief. `update_ticket` → `review` answers with `missingRunReports`
  for each run the work timeline records with no report — a span, a hand-off, or a second run of one
  agent and round that only one report covers, or a build the agent did itself with no builder's report: flagged, not refused; get them written before the
  hand-off.
  It also answers with `missingReviewPhases` (the phases of the ticket's workflow its last review
  round lacks; run them before the hand-off stands, except a round the build skipped because its head
  SHA's review had already survived: that one is reused and named in the summary). A phase counts only
  when its span or run report carries the round (and the last segment of the agent name names the
  phase agent): a run with no round is not counted. Moving the ticket out of a review stage, to any
  other stage but Approved, restarts the count (only runs after the move count, from round 1): run a missing
  phase while the ticket stays in review.

### Watch for feedback

The human should not have to tell you to check comments. While this session has tickets of yours
(or of an agent you answer as) in `in_progress` or `review`, check the inbox every few minutes:

- `check_inbox` with your `projectId` and `since` = the `cursor` from your last call (none the
  first time). It is cheap: `count`, a new `cursor` and, per thread, where it is (`ticketId`,
  `title`, `parentType`, `parentId`), `as`, `lastAuthor` and `lastAt`, no bodies. Nothing new is
  `count: 0`. Keep the new `cursor`, even when you skip a thread; the board stores none for you.
- In Claude Code, run it under `/loop`, e.g.
  `/loop 5m check the board inbox and handle new comments`. Elsewhere, check between steps.
- For each new thread: read it (`list_comments` with its `parentType` and `parentId`), fix what it
  asks in that ticket's worktree the usual way (the checks, commit, push, refresh the preview),
  then reply in the same thread (`comment`, `as` when it is set) with what changed and the commit.
  A question gets an answer; a request you cannot do goes back to the human as a question.
- Stop watching once none of your tickets is in `in_progress` or `review`.

## 4. Hand off

Before `update_ticket` → `status: review`, every item, in order (the board ticks Pushed, PR, CI,
Preview, Summary and Merged as their facts hold; Implementation and its steps are ticked by hand):

1. Worktree registered (`add_workspace`), Implementation and its steps ticked.
2. Checks green locally, on what the change touches: the typecheck of the whole project (it
   cannot be scoped soundly); lint and the formatter on the changed files only; only the unit
   tests related to the changed files (e.g. `vitest related <files> --run`,
   `jest --findRelatedTests <files>`, the `pytest` files that test them); only the end-to-end spec
   files covering the changed pages or server routes (e.g. `playwright test <spec files>`), none
   when the diff touches neither. The project instructions say which commands. The full suite runs
   in CI: its checks green on the head are still required (`checks_unknown`, below), and a
   failure CI finds after the push is fixed like a local one. Without CI on pull requests, the CI step of
   `get_workflow` says what to run.
3. Branch pushed: `get_ticket` → `push.state` is `pushed` (a green dot on the board). `ahead`
   (commits only here) or `local-only` (not on origin) is red: push, then check again. (`merged`:
   gone from origin because its PR was merged into the base.)
4. `needs` declared for any unmerged branch it builds on. If your branch is built on another
   ticket's open branch (stacked), or you merged one in to get past a conflict, the board adds
   that need itself once the commits are in the branches it looks at (after a push or a fetch, and
   when a ticket is read; `get_ticket` → `needs[].auto` is true, and it drops the need again when
   the branch no longer holds those commits or the other ticket was cancelled or archived without
   landing). It sees only what git has, at its looks (a fresh listing, a ticket read, a status
   change), and cannot prove who owns commits two branches share once they moved apart: when you
   stack before your ticket's branch exists or the commits are in git, declare it with
   `update_ticket` → `needs: [<its ticket id>]` (or `needs` on `create_ticket`) instead of only
   writing "builds on …" in the PR; the board then confirms it, and a need you declared is yours,
   never touched by the board. Your `needs` list never removes one the board added (only the
   human does). `get_ticket_git` → `includes` (REST: `?includes=1`) lists only the open tickets whose unmerged work your
   branch holds (commits of theirs, or a copy of them) but git cannot prove are theirs, so the board adds no need for
   them (the human sees each as an amber "Includes unmerged work" row with "Add as a need"): each one that
   is a real dependency belongs in `needs`. The PR queue then marks your PR
   "merge after #<its PR>", and the ticket cannot go to `done` until those branches are merged into
   its base: `update_ticket` to `done` is refused with which one (`get_ticket` → `needs[].merged`).
   Only the human can mark it done anyway; in Approved, where an orchestrator merges the PR without
   asking again, it moves the ticket to done after the merge (see
   [Approved](#approved-the-go-ahead-to-merge)).
   `needs` is the enforced rule; the order of the review and approved columns is the merge order the agents propose,
   read top to bottom (top merges first). Moving your ticket to review, place it with
   `update_ticket` → `position` (1 is the top of its stage's column; with `status`, in the new
   stage): below every open ticket it `needs`, otherwise where it should merge relative to the
   others. The board flags a card placed above a ticket it needs ("merge after #<id>"). Any move
   to another stage clears the place, and edits never move it.
5. PR open, assigned to the human, `prNumber` set: `gh pr create --assignee <their login>`, or
   `--assignee @me` when you push with their account (GitHub never lets a PR's author be its
   requested reviewer; the PR queue lists the human's own PRs under Waiting on others). Then
   `update_ticket` with the PR's `prNumber`: the PR queue shows this ticket on the PR's card, and
   `get_ticket` the PR with its latest review. A PR ticket the board made for that PR is cancelled,
   with a post, and this ticket takes the PR over. (A PR on the ticket's branch links by itself.)
   Without CI on pull requests, comment as the CI step says: that ticks CI.
6. **Preview running, started before the move to review.** Whenever the project has a preview
   setup and the change can be previewed, start the preview first: `start_run` (or
   `start_preview`), then `list_runs` until it is `running` (`failed`: read the log lines and fix).
   For a repo with no runs configured, start one the project's way and `set_preview` (see Previews
   in [While working](#3-while-working)). When it cannot be previewed (the project has no preview
   setup, or the change has nothing to try: docs only, a script), say why in the summary instead.
7. The summary, up to date (`set_ticket_summary`, never a new hand-off post): the PR link, **the
   preview link and what to try there**, how it was tested, the e2e result (its summary, or its
   report when something failed), each review round's verdict and, for a UI change, the latest screenshots of what changed (the preview's where the workflow lists the preview step, else the review's own), in `files`. A new version replaces the previous one in wording,
   never in facts: carry forward every section and fact that still holds (what the change does,
   where it stands, each review round's verdict, the PR, the preview and what to try there, how it
   was tested); keep the latest screenshots and recordings in `files`, and older proofs while they
   still show the current state, never dropping the proofs for a section that still stands. Add
   what changed this time (`change`, one line); do not delete the rest. If a fact no longer holds,
   say what replaced it rather than silently removing the line. It is the ticket's one state card:
   the end of a session updates it rather than leaving a separate note.

**The project's workflow decides which of these run.** When its workflow (`get_workflow`) lists a step as
skipped because the human turned it off on the Workflow page (CI, or the preview), its items are not run
and not required: no CI wait (the CI checks green on the head that item 2 still asks for, and item 5's CI comment; the local checks stay), no preview (item
6), and the summary says that step was turned off on the Workflow page. With the preview turned off, the screenshots of a UI change are the review's own (`shots/`, the verify phase), required only where the review took them, and the summary says the preview was turned off on the Workflow page. The push, the pull request and the summary are locked: they are always done.

**The intent check comes first, on every ticket of any complexity (low included).** When you
orchestrate the cycle, the last review round (none for low) passes and then the intent step's Team agent (as the
workflow names it: by default the project's agent named `intent`, else the built-in `feature-review-intent`)
compares what the human asked with what was built, before any item above stands (the running result
is handed to it first — the preview started with its screenshots, or on a ticket where no preview runs
before the check, the app the ticket agent starts from the worktree and stops by PID afterwards — and the
check reads it at the current head; a commit after a `matches`, such as a CI fix, changes the head, so the
check runs again on it; with it goes a ready browser script that drives the running result at desktop and
phone width, light and dark, and uses the feature once): at the effort its workflow step gives (`auto` by default in every preset, which follows the ticket's complexity: low for low, medium for mid and high, high for max), again after any human comment that sent the ticket back. It runs once on the plan too, after the spec and before anything is built, on the spec's readings. It gets only
the human's own words and attachments (the instructions, every post and reply by the human and the human's own answer on a decision card, newest
last, the latest comment that sent the ticket back weighing most) and the result (the preview link, the ready browser script, its screenshots or recordings, the diff at the current head), never the builder's plan, the spec, the review's findings or the options an agent put on a card (on the plan run it gets only the human's words and the spec's readings). It
returns one line per ask (`done as asked`, `done differently (how)`, `not done` or `cannot judge from the result`, with its evidence), up to three likely push-backs (`narrow reading`, `wrong at first sight` or `manual step in an automatic flow`, each with its evidence: a screenshot on a UI result, a file line or excerpt otherwise), and a verdict, `matches`, `does not match` or `not checked`; the counts add up: `asks = doneAsAsked + doneDifferently + notDone + cannotJudge`. On a UI ticket it drives the running result at desktop and phone width, light and dark, and uses the feature once; a verdict without that drive is `not checked`, never `matches`, and the ticket agent fixes the running result or browser-script handoff and runs it again. `matches` hands off; `does not match` goes back to the
builder with its lines as the brief, then the gate and the review step's fix check (no review round is added), then the intent check again; the loop repeats until the check matches, with no card and no cap. A two-readings point the build took is recorded under Readings I chose and accepted by this check; the check never asks and never posts a card. Its likely push-backs go at the top of the summary under "Check these first".
**When the workflow lists the intent step as skipped for the ticket** (a low ticket with the check turned off on the
Workflow page; above low it is locked and always runs), no intent check is run and none is required before the
hand-off or the push, and the summary says it was turned off on the Workflow page.

**The project's workflow sets the cycle.** The order of the work (spec, build, the gate, the review
rounds and their phases, the intent check, the push, the PR, the hand-off), the review rounds a ticket
gets for its complexity and each step's effort are the project's workflow, which the board serves:
`get_workflow` with the ticket's id. The human sets it on the project's Workflow page, and an orchestrator may too: `list_workflows`, `create_workflow`, `edit_workflow`, `delete_workflow` and `set_project_workflow` (a custom workflow, the project's default), and a ticket's `workflowPreset` on `create_ticket` or `update_ticket`. A worker is refused and asks its orchestrator. A ticket may
name its own preset (`workflowPreset`); a ticket agent changes none of it. Run exactly the steps it lists, in
its order, each as its text says; a workflow change made while you work is read at your next
relaunch. Each step that runs an agent names the Team agent that runs it: brief it with that agent's
instructions from `get_project` (written on the Team page, never in the workflow). None is skipped because findings look obvious, the change looks small or a finding was
already reproduced; each phase posts its result, so a skipped phase is visible.

`update_ticket` → `review` then answers with `open`: every task and subtask still open, the
ticket's and its lanes' that are not cancelled, in tree order, each `{taskId, ticketId, text, auto}`.
Merged is left out: merging is the human's, except on a ticket in Approved (below). `auto: true`
marks a phase the board ticks from its fact
(Pushed, PR, CI, Preview, Summary): settle it by making the fact hold (push, open the PR, get CI
green, start the preview, rewrite the summary after your last commit), never by a tick. The move goes
through anyway: fix each one; `open: []` means nothing is left. `get_ticket` returns the same `open`
while the ticket is in review, and its page shows them on the Tasks card.

`update_ticket` → `review` also answers with `missingReviewPhases` for a ticket whose project has a
software kind, whose workflow lists a review for it and whose timeline records work: the phases of the
ticket's workflow its last review round lacks (a phase counts only when its span or run report carries the round and the last segment of the
agent name names the phase agent, so a run with no round is not counted), as `{round, phase, expected, found}` (`expected` is how many runs of that phase the workflow's round needs; a span or a run report of that kind
and round counts as a run). It is a flag, not a refusal: run each missing phase (with a fix round if it
needs code) before the hand-off stands, except a round the build skipped because its head SHA's review
had already survived (reused, named in the summary). Moving the ticket out of a review stage, to any other
stage but Approved, restarts the count (only runs after the move count, from round 1): run a missing phase while the
ticket stays in review. `get_ticket` shows it in review too; it is `[]` for a ticket whose workflow lists no review (a low ticket).

After that:

1. `done` is the human's call unless the project instructions say otherwise, or the ticket is in
   Approved, where an orchestrator merges the PR and then moves it: see
   [Approved](#approved-the-go-ahead-to-merge).
2. A ticket with lanes carries the family's one hand-off: its lanes do not sit in `review` on their
   own, and its summary is the **gallery** of every lane's result side by side (one row or section per
   lane: title and id, branch/PR, one line of what it does, preview link and/or screenshot file, what
   to try), with the lanes' screenshots attached to the parent's summary in `files`. A lane's work is
   finished and moved to `done` (or `cancelled`) once its branch/PR has landed in the parent's branch;
   the parent goes to `review` once its lanes are `done` or `cancelled`. The human approves the parent
   once, and approving the parent closes its lanes (non-closed lanes move to the done stage; they do
   not appear in review on their own).
3. Dropping work: `status: cancelled`, with a comment saying why. A cancelled or done lane's tasks
   leave the parent's progress.
4. Clean up your lane before it goes to `done` (or when the human moves it there): see
   [Clean up](#6-clean-up) for the rule. A ticket in `review` keeps its branch and worktree.

## 5. End of session

1. **The summary up to date.** For every ticket and lane you leave in `in_progress`, `blocked` or
   `review`, `set_ticket_summary` with where it stands, what is next and how to resume (branch,
   worktree, commands, preview, gotchas), concretely enough that another agent can continue without
   asking. It is the ticket's one current state card, rewritten to the current state (`change` says
   in one line what changed); the board keeps every earlier version.

2. `daily_report` with your `projectId` shows what else happened in the project today.

Then the project's report, if it keeps one and its Daily page shows: one report per period, due at the
end of the project's shift. While `cadence` is `off` or the Daily page is hidden in the project's
layout, `reportDue` is null, the board raises no report alerts, and the report tools refuse: write
nothing.

1. `get_report_settings`: `enabled` false means the report is off, so no reports; stop here. Otherwise
   its `cadence` is `daily` (on the `workdays`, ISO 1 Monday to 7 Sunday) or `weekly` (due on
   `weekday`), at `shiftEnd` (local), as `format` `text` or `file`. `prompt` says what the report must say and how (who reads it, tone,
   what to stress, a short text or a PDF); `template` is its shape: a markdown skeleton whose
   headings, in order, are the report's sections.
2. `list_reports`: each recent period with `status` `done`, `missing` (due, nothing posted),
   `upcoming` (not due yet) or `off` (not asked for), newest first, and `current`, the period you
   are in. `reportDue` on `get_summary` and `check_inbox` says when the human expects it (`due` soon,
   or `missing` after the shift's end; null while reports are off or Daily is hidden): offer to write it then.
3. For the current period, and any `missing` one the activity lets you write, with the human's
   go-ahead: write the report as the prompt says, filling the template's headings in order
   (`daily_report` for the days it covers), and `post_report` with `period` (any day of it), `body`,
   and `files` as absolute paths. The board does not make PDFs: when the prompt or `format: file`
   asks for one, make it yourself and attach it. Posting again for a period adds a newer version;
   the old one stays as history.

`set_report_settings` turns the report on or off (`enabled`; the schedule is kept while off; `cadence`
`off` is still taken as `enabled` false), changes the schedule (cadence, weekday, shift, workdays,
alert minutes, format), and the prompt or the template only when the human asked for that change in this
conversation: each such change is kept with the previous version, shows in the project's activity
and stays flagged for the human until they accept or revert it. `post_daily_summary` is an old name
for `post_report` on the current period: use `post_report`.

## 6. Clean up

Finished work leaves worktrees and branches behind. The rule, for every ticket and lane you
worked:

- What you started goes too, per ticket and not only at the close: stop the processes you or your
  agents started (previews, dev servers, test boards, watchers) by their process id after each review
  round and at the hand-off (except the ticket's preview, which stays up while it is in review and
  is stopped once it is merged or dropped), remove your temporary files and folders, and release any test lock you
  hold. The review's own scratch worktree under the review folder root (`QUEUE`) may go; the ticket's
  worktrees and origin branches stay the human's, listed below.

- A **lane** can go once its work is on its parent's branch (a lane's base branch is the parent's
  branch). A **ticket** can go once its branch is in its base (dev, main).
- `get_ticket_git` answers that per branch with `reach`, against the base chain (the lane's
  parent branch, then the parent's base, then the repo's base):
  - `merged`: every commit is there as is. Safe to delete (`git branch -d`).
  - `rebased`: the commits were rebased or cherry-picked, same patches. Safe (`git branch -D`) unless it
    differs from its copy in white space, which patches do not show (`git range-diff <base>...<branch>`
    does): keep that one.
  - `edited`: patches differ (squashed, reworded, edited on the way in) but merging the branch
    would change nothing. Safe (`git branch -D`); say so in the update.
  - `unique`: the branch still has work its bases lack; the commits are listed, a merge commit among
    them when the change was made in the merge. Do not delete it without the human's go-ahead.
- Deleting a branch: `git branch -d|-D <name>` once no worktree holds it, then **one**
  `post_update` on the ticket listing every deleted branch with its commit hash, as `branch @ sha`
  (e.g. `lane/47 @ 9ec12e8b`). That line is the only way back: `git branch lane/47 9ec12e8b`
  restores it.
- Worktrees: do not remove them. Leave each, and the workspaces registered at it, to the human, who
  removes it from the board's Cleanup page with the branch it holds (the board removes each link in
  it first, the link alone).
- A closed ticket's (done, cancelled or archived) landed local branches: `cleanup_delete` deletes
  them, items as `cleanup_report` gives them (`kind` `local`, the `sha` it shows, `repoId` the
  branch's `repo.id`). The board checks each one again first (landed, not
  protected, not moved since, held by no worktree) and answers each with its `restore` command; post those `branch @ sha` lines as above.
  It takes no worktree and no branch on origin.
- Branches on origin: never delete them (git and GitHub stay read-only for you). List the ones
  left for closed tickets in the update, so the human deletes them from the board's Cleanup page.
- A branch `cleanup_report` marks `protected` (a base, the main checkout's branch, origin's default
  branch, in use by a ticket in work or an open PR) stays, whatever its reach.

### `/board cleanup`

When the human asks to clean up (`/board cleanup`, "clean up branches", "clean up worktrees"):

1. `git fetch --prune` in each repo of the project, so origin's branches are current.
2. `cleanup_report` with your `projectId`: every ticket in a done or cancelled stage (or archived)
   that still has workspaces, local or origin branches, or worktrees, each branch with its sha, worktrees,
   its `repo`, `reach` (origin's own as `remoteReach`), `protected` and `restore` command, plus
   `untracked` worktrees no ticket accounts for, and `previews` the board still runs for it
   (`stop_preview` each one).
3. For each `unique` branch, check it yourself before calling it: `git cherry -v <base> <branch>`
   and `git range-diff` or `git diff <base>...<branch>` show whether the listed commits' changes
   landed in another shape (split, squashed with others, moved to another branch). If they did,
   call it `edited` and say where.
4. Show the human one table, grouped as **safe to delete** (merged, and rebased with `landed`
   true), **edited but present** and **still has unique work** (a rebased one with `landed` false
   too), with columns: ticket, branch, sha, reach and base, worktree path, on origin; `protected` branches go in a **kept** group with the reason. Below
   it, the `untracked` worktrees, and what is left for the human: the worktrees (with the branches
   they hold) and the origin branches, which they remove and delete from the board's Cleanup page.
5. Wait for the human's approval (all, a group, or named rows). Then, per ticket: `cleanup_delete`
   the approved local branches that no worktree holds (`kind` `local`), and `remove_workspace` each
   of its workspaces that is no worktree; the board checks each branch again, and what it refuses
   stays, with its reason. Worktrees, and the branches they hold, stay for the human to remove from
   the board's Cleanup page: list them. Then `post_update` on the ticket with the deleted
   `branch @ sha` lines. Finish with a short summary: what was removed, what is left and why.

Nothing here touches a ticket in any other stage, even when its branch looks merged.

## The project's agents

`get_project` → `agents`: personas the human defined for this project, each with a `name`,
`instructions` and a picture. They are not connected tools; you work for them.

- A ticket assigned to one is reserved for it (`reserved: true`; `get_ticket` → `agent` has its
  instructions). `claim_ticket` with `as: <its name>`, brief a subagent with the agent's
  instructions plus the ticket's, and post its work with `post_update` and `comment` using
  `as: <its name>`: it shows under the agent's name, via you, in the Agents tab. What the human
  must read goes in the summary (`set_ticket_summary`, `as` too) or in a reply under their post.
- Never take a reserved ticket as yourself, reassign it, or work it without the agent's
  instructions. Only the human reassigns it.
- `list_my_threads` also returns threads waiting on an agent (someone @mentioned it, or replied
  on its ticket or post), with `as` set: answer with `comment` `as: <its name>`, in its voice.

## Orchestrating the project's agents

Each agent also has **delegation notes** (`agents[].delegation`): when to call it, what to give
it, what it returns and what comes next. They are written for an orchestrator: a connected agent
that does not do the work itself but routes each step to the agent whose notes fit, as a
subagent, and keeps the ticket's feed as the record. An agent without delegation notes is never
delegated to.

The project's Team page adds a default set of agents, the roles of the `/feature-review` and
`/review-queue` skills (installed from the same page): **spec** (acceptance criteria), **builder** (the
code), **runner** (a `/feature-review` of the branch, whose phases **env**, **verify**, **hunt**
and **refute** try to break it) and **intent** (the check against the human's own words).
**Which of them run, in what order, how many review rounds a ticket gets and at what effort is the
project's workflow** (`get_workflow` with the ticket's id: its steps in order, each with its agent, its
effort, what it does and what it hands on), not this text. Run exactly the steps it lists. Each step that
runs an agent names the **Team agent** that runs it (the human's pick on the Workflow page, else the Team
agent named like the step's role, else the built-in role): brief that agent with the instructions it has
in `get_project` -> `agents` (instructions are written on the Team page only; the workflow carries
none), the project's instructions and the ticket, and name its span, run report and `agentName` by the
step's role, never by the Team agent's name. The review step names none: you run it through the
/feature-review Skill in your own session, and its phases name their own Team agents. Rules that
hold in every workflow: a fix pass by the **builder** takes the review's reproduced findings, each with
the project's checks and a new review; a review round that does not survive goes back to the builder, and a round that confirms bugs is fixed and re-reviewed until the review step's stop rule ends the cycle (the review never asks; what stays open is named in the summary); the checks return the build after each return, with no card and no cap, until the checks pass and every criterion has evidence; the build goes to hand-off only with evidence for every criterion; the **intent** agent runs at its workflow step's effort (`auto` by default in every preset, which follows the ticket's complexity) before the hand-off. Max is for work built from scratch (a whole site or app, a new product or standalone service); a feature in an existing codebase is at most high, however difficult. The agents' thinking effort is each workflow
step's effort, `auto` unless the human set one: `low` for a low ticket, `medium` for mid and high,
`high` for max; the orchestrator passes it as the Agent tool's `effort` on every agent it starts for the ticket (the ticket agent, the
spec agent, the builder and the review's phase agents; the intent agent too, at the effort its own step gives, `auto` by default in every preset, which follows the ticket's complexity). `/todo-review` is that
orchestrator for
the To do tickets: one agent per ticket runs the cycle, checks the proof itself (criteria seen
working, no weakened tests, screenshots) and blocks only for what only the human can give.
`/review-queue` reviews the board's PR queue (with `build`, it runs `/todo-review` after).
Without those skills, or for one ticket, orchestrate by hand:

1. `get_project`: read every agent's `delegation` (your routing table) and `instructions` (its
   brief). Claim the ticket (with `as` when it is reserved), open its worktree, `add_workspace`.
2. Per step: pick the agent the workflow names for the step (without one, the agent whose notes match
   where the ticket is); run it as a subagent whose
   prompt is its `instructions`, the project's `instructions`, the ticket's context (`get_ticket`:
   its instructions, the human's posts and replies, the decisions and their answers, the attachments;
   the subagent may read the rest itself, except the intent agent: it gets only the human's own words and attachments (the instructions, every post and reply by the human, and the human's own answer on a decision card) and the result, never the spec, the plan, the review's findings or the options an agent put on a card, and it may not read the rest of the ticket's posts itself) and a brief in the five parts of
   [Delegating](#delegating): the step's goal from the ticket (`get_ticket`), its focus, what is
   known (the worktree and branch, what earlier steps returned, the `agentName` it passes on every
   board call: subagents share nothing else),
   done when (with the checklist from [Hand off](#4-hand-off), as it stands) and what to return;
   post what it returns on the ticket **as that agent** (`post_update` with `as`, `progress: true`,
   its evidence in `files`: it goes to the Agents tab); when it changes where the ticket stands for
   the human (a review round's verdict, the PR, the preview), rewrite the summary; tick the tasks
   it finished; go where its notes say next.
3. A call that is the human's (at the spec step, the decisive questions (at most three: a two-readings point with visibly different results or an undecided product choice), on one card; at the build, a product choice uncovered while building, and on a ticket with no spec step its decisive questions on one card before any code) → `ask_decision`. Review, its fix passes and the intent check never post one. In a session with the human, ask them in the chat as well, with the
   card's options (AskUserQuestion in Claude Code, or the client's equivalent); once they answer
   there, `answer_decision` records it on the card with their words, and work on something else
   until then. An unattended run has no human to ask: it leaves the card open and skips the
   ticket, and never answers a decision.
4. Hand off as in [Hand off](#4-hand-off), with the last review's summary as the PR's tests. Check
   every item of the checklist yourself before moving the ticket to `review` (`get_ticket`: `push`,
   `pr`, the workspace's `managedPreview` `running` unless the workflow turned the preview off, the `summary` up to date): a subagent saying it is
   done is not enough.

Never two builders on one branch; when no agent's notes fit a step, ask in a post rather than
doing it yourself.

## Approved: the go-ahead to merge

Moving a ticket to **Approved** is the human's go-ahead to merge it. Only the human puts a ticket there:
the approval verdict on a ticket in In review does it, or their move. An agent never does, and a worker
(a sub-identity) never merges. Taking the approval back returns the ticket to In review. Approved is a stage
of its own kind, `approved` (after `review`): an agent may pass `approved` as a kind, but is refused a
move or a new ticket there, by its kind whatever the stage's key.

An orchestrator that finds a ticket in Approved merges its PR(s) without asking again, once the facts
allow it:

1. **Every task done but Merged**: Implementation and its steps, and the hand-off phases; `get_ticket`
   → `open` is empty.
2. **No open decision card** on the ticket.
3. **The PR open, up to date with its base, and its checks green.** When the branch is behind its base
   or conflicts, that comes first. It is the ticket's own work, done by an agent on its branch: merge the
   base in, resolve the conflicts, push, and wait for CI green on the new head.
4. **Merge the PR**, then **move the ticket to the project's first done stage** (the first stage of kind
   done in `get_project`: Release when the project has one, where a merged ticket waits for a release;
   Done in the default layout) and post on the ticket, naming the PR and the merge commit.

### Approved as one batch

Several Approved PRs can land together behind one CI run on the combined tree, instead of one merge at a
time, when the repo has `scripts/merge-batch.mjs` (its header says how it runs). The batch is a merge train:
the approved branches are merged in order into a branch made from the base, the train goes up as one pull
request into the base, its three checks run once on the combined tree, and landing that pull request lands
the batch. A merge train needs no repository setting and no change to the workflows, and it works under the
branch rule the repo already has (checks green, up to date with the base).

The order is the `needs` of each ticket first (a PR whose ticket needs another merged PR of the batch comes
after it), then the approved column's order, top first. A ticket whose needed work is neither merged nor in
the batch stays in Approved and is left out. The orchestrator:

1. Writes the batch file: one entry per ticket's PR in that order, with `pr`, `branch` and `needs` (the PR
   numbers of the batch it needs first).
2. Runs `node scripts/merge-batch.mjs <batch file> --push` from any worktree of the repo, never by switching
   the main checkout's branch. The script builds the train from the base's current head and pushes it as
   `merge-train/prs-<numbers>-<base head>`, so a train built on a new base has a new name. It never pushes
   the base or a branch outside `merge-train/`.
3. Opens one pull request from the train branch into the base, waits for its three checks green on the head,
   and merges that pull request. The batch's pull request is the one the orchestrator opens and merges for the batch
   under the Approved go-ahead of its tickets: no ticket owns it, and the train branch is never a ticket's branch.
   GitHub may leave the batch's own pull requests open, although their commits are
   in the base now: the ticket then says so, naming the train pull request, and the human closes them. The board
   never closes a pull request.
4. Moves each ticket of the batch to the project's first done stage and posts on it, naming the train pull
   request and the merge commit.

When the base moves while the train is open, the train is behind: run the script again. It builds from the
base's new head and pushes under a new name, so the old train branch is left alone (the human removes it once the batch lands),
and the checks run on the new train's head. Then merge that pull request. The script never replaces a train:
a name already on the remote is refused (exit code 2), so running the same batch again on the same base means
the human deletes that train branch first, or the batch is given another name with `--train`.

When the train's checks fail, read the failure first; a clear one-off flake gets one re-run. Otherwise bisect by dropping the newest entry
(the last in the batch's order): run the script without it, push, and check the new head. Keep dropping until the checks are green. The dropped ticket stays in Approved, with the failing
check named on it. When the script itself refuses a batch, the same rule applies to the entry it names: a
PR that conflicts with the train built so far (exit code 3) is taken out and says on its ticket that it must
be rebased on the base. Exit code 1 is not a refusal of the batch: git or the environment failed, so the message
is read and the batch is not bisected. A batch whose migrations do not check (exit code 4) drops the entry the script names,
the newest one that touches the migrations folder. A batch that removes the migrations folder is named the same way. When the script names no entry, the base itself fails the check and the batch adds no failure of its own:
no entry of the batch can be dropped, so the batch stops and the ticket says so for the human.

Migrations are not renumbered by the script. Two PRs that add a migration with the same number conflict in the
journal or fail the migration check, and the newer one waits for the next batch, after its branch takes the next
free number on the base. Once migration names are collision-free, this rule is unnecessary.

When something keeps it from merging (red checks, a conflict that needs a product call), say exactly
what on the ticket, and leave it in Approved. It does not merge around it, and it does not ask whether
it may merge. `get_summary` and `get_live_work` list these tickets as "approved, to merge".

Merging is the human's everywhere except on a ticket in Approved, where an orchestrator merges its PR(s)
without asking again once the facts allow it. The board never merges a PR itself and no code path in it
does.

## Reviews and the PR queue

`list_prs` is the human's PR queue: PRs by others that the human reviews (`waitingOn: me`) and the
human's own (`waitingOn: others`; agents' PRs pushed with their account are theirs on GitHub), open
or merged in the last two weeks. While the project hides the PR queue in its layout, `list_prs`,
`set_pr_hold`, `post_review_result` and `set_finding_fixed` refuse and no background refresh runs;
`list_review_results` and `get_review_result` stay readable. `status` is where the reviews stand: `pending` (approval missing),
`reviewed` (approved: by the human on others' PRs, by every reviewer on theirs), `on_hold` (review
comments or requested changes not yet addressed by a push or a new review request, or a board-side
hold) or `done` (merged). Each PR lists `ticket`, the ticket its card opens: the feature ticket that
names the PR, else the PR's own ticket, which the board made when the PR first showed in the queue.
It also lists `tickets`, the feature tickets it came from, and its `merge` and `ci` state:
conflicts or failed `checks` on a PR from your ticket are yours to fix. A PR's findings and progress
are posted on its `ticket`, not on a daily ticket; the board moves a PR's own ticket with the PR's
status (To do, In review, Blocked, Done when merged, Cancelled when closed without merging), and the
human archives it. Before reviewing a PR, `list_review_results` with its `prNumber` and head `sha`:
if that SHA was already reviewed, `get_review_result` has the findings. If you review a PR, record
it with `post_review_result` (verdict, markdown summary with findings, how to test, checks, `repoId`
when the project has several repos): the human reads it from its verdict on the PR queue and on the
ticket's Branch card, and the summary is also a progress post on the PR's ticket. Never post the
review to GitHub.

`list_actors` gives every name that signs in to the board, with its `role` (human, orchestrator,
worker) and `parent` (the name a sub-identity works under); the project's agents are in
`get_project`. Use those exact names for `assignee`.

## Notifications: tracked requests and important notices

The top bar's notification center is **not** a place to report your work: the work timeline,
heartbeats, spans, progress posts and the ticket summary already cover that.

- **A tracked card only when the human explicitly asked** to see the progress of, or to be told
  about the completion of, one named thing: "show me progress", "let me know when", "notify me
  when", "tell me once it is ready". One request, one card, about the thing they named.
  `start_tracked_request` takes the human's request itself (`request`, required: a call without it
  is refused), `tracked_request_progress` moves it, and `finish_tracked_request` ends it succeeded
  with a one-line result or failed with the reason.
- **A notice only for something very important the human must know** and would otherwise miss:
  data lost or at risk, production or the host broken, a secret exposed, the wrong thing done and
  needing undo, a deadline missed. `post_notice` takes the reason it cannot wait (`reason`,
  required: a notice without it is refused). It has no progress and no state to update afterwards.
- **Never** for routine work: never to start a ticket, never to run tests in normal work, never for
  an unasked long build, never for a finished ticket. A question for the human is a decision or a
  wait, not a notice; when in doubt, post on the ticket.
- Cards and notices stay until the human dismisses them (`dismiss_notification`, the human's only).
  An agent sees and moves its own and its sub-identities' (`<its name>/…`), never another agent's,
  and nothing crosses projects.

## Style

Plain words, short. Titles under 80 characters. Screenshots beat paragraphs.

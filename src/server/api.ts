import fs from 'node:fs'
import { Readable } from 'node:stream'
import { z } from 'zod'

import { db, schema } from '#/db'

import {
  AGENT_CLIENTS,
  COMMENT_PARENTS,
  COMPLEXITIES,
  PREVIEW_LIMIT,
  SKILLS_TRACKING,
  STALL_MINUTES,
  STAGE_COLORS,
  STAGE_KINDS,
  FEED_TABS,
  SEND_BACK_CHECKS,
  SEND_BACK_REASONS,
  WAITING_LONG_DAYS,
} from '#/lib/constants'
import { LANGUAGES } from '#/i18n/languages'
import { AGENT_TOKEN_NAME } from '#/lib/agents'
import { CHARACTERS } from '#/lib/characters'
import { hasGitSide, KINDS } from '#/lib/kinds'
import { isPictureSize } from '#/lib/pictureSizes'
import { RESUME_COMMAND_MAX, RESUME_TIMEOUT, resumeCommandProblem } from '#/lib/resume'
import { ResumeTemplateBody } from '#/lib/resumeTemplates'
import { ALL_SCOPE, onlyProject, type Scope } from '#/lib/scope'
import { NAV_PAGES } from '#/lib/scopePages'
import { MAX_TAG_LENGTH, MAX_TAGS } from '#/lib/tags'
import * as agentCards from './agentCards'
import * as alertActions from './alerts/actions'
import { evaluateAlerts } from './alerts/evaluate'
import { combinedFeed, notificationFeed } from './alerts/feed'
import { registerForTest } from './alerts/registry'
import { clearSummaries } from './alerts/work'
import * as agents from './agents'
import * as language from './language'
import * as bugReports from './bugReports'
import { connectMcp, mcpStatus, turnOnOpencodeDelegation } from './mcpConnect'
import { combinedRoadmap, roadmap } from './roadmap'
import * as runConfig from './runConfig'
import {
  isActive as runActive,
  removeRunConfig,
  restartRun,
  runLog,
  runState,
  startRun,
  stopRun,
} from './runs'
import * as ticketRuns from './ticketRuns'
import { addDefaultAgents } from './defaultAgents'
import { AGENT_ROLES, listActors } from './actors'
import { callerInfo, isAgent } from './auth'
import { authRoutes } from './authApi'
import { previewBranch } from './branchPreview'
import { cleanupReport, combinedCleanup } from './cleanup'
import { DeleteItems, startCleanupDelete } from './cleanupActions'
import { authMode, servedEntrance } from './config'
import { combinedDaily, dailyReport, today } from './daily'
import { WAIT_MAX_SECONDS, waitAndReport } from './answerWait'
import { jobSteps, STEP_JOBS } from './chartSteps'
import * as charts from './decisionCharts'
import { getProjectMap, setProjectMap } from './projectMap'
import * as features from './features'
import * as stageHistory from './stageHistory'
import { sendBackStats } from './sendBackStats'
import { combinedGallery, GalleryQuery, listGallery } from './gallery'
import { createDir, listDirs } from './fs'
import { assertRepo, listBranches } from './git'
import { checkHostTools, readyHostTools } from './hostTools'
import { presetTools, retryResume, templateTools, ticketResume } from './resume'
import { HttpError, intParam, notFound, readJson } from './http'
import * as jobs from './jobs'
import * as leftovers from './leftovers'
import * as instructions from './instructionsHistory'
import {
  isActive,
  managedPreview,
  previewLog,
  restartPreview,
  startPreview,
  stopPreview,
} from './managedPreview'
import { handleMcp } from './mcp'
import { pictureCopy } from './pictures'
import { linkFor } from './previewProxy'
import * as needs from './needs'
import { combinedLiveWork, getLiveWork } from './liveWork'
import { checkOpencodeConfig } from './opencodeConfig'
import * as notes from './notes'
import * as projectAgents from './projectAgents'
import * as prs from './prs'
import { combinedPush, projectPush, refreshProjectPush } from './push'
import { stopLinkPreview, stopLinksAndPreviewsOf, stopProjectLinksAndPreviews } from './linkPreview'
import { combinedPreviews, projectPreviewsPage } from './projectPreviews'
import { pushedToday } from './pushedToday'
import * as projects from './projects'
import { reportsDue } from './reportDue'
import { generateReport } from './reportGenerate'
import * as reports from './reports'
import * as settingsHistory from './reportSettingsHistory'
import { reportsOverview } from './reportsOverview'
import * as projectFolders from './projectFolders'
import * as repos from './repos'
import * as reviews from './reviews'
import * as runReports from './runReports'
import { ApiRouter, type Handler } from './router'
import { pickProjects, scopeParam } from './scope'
import * as stages from './stages'
import { fileStore, parseRange } from './storage'
import * as skillTokens from './skillTokens'
import * as tokens from './tokens'
import { changeUpdateSettings, checkForUpdates, installUpdate, updatesState } from './updates'
import { combinedSummary, getSummaryInTurns } from './summary'
import { deleteUnattachedUploads } from './unattached'
import * as unanswered from './unanswered'
import * as work from './workTimeline'
import * as workflow from './workflow'
import * as workflowHistory from './workflowHistory'
import { assertMayChangeWorkflow } from './workflowHistory'
import * as uploads from './uploads'

const json = (data: unknown, status = 200) => Response.json(data, { status })
/** A file never changes under its address: the browser keeps it, and signing out drops it (authApi.ts). */
const KEPT = 'private, max-age=31536000, immutable'
const id = (p: Record<string, string>, k = 'id') => intParam(p[k]!, k)

/**
 * A read whose project may be several or all (scope.ts): `one` answers for a single project, as it always did,
 * `several` for a list or all. A route that takes one project's id through `id` refuses both with a 400.
 */
async function scoped(
  value: string,
  one: (projectId: number) => unknown,
  several: (scope: Scope) => unknown,
  name = 'id',
) {
  const scope = scopeParam(value, name)
  const projectId = onlyProject(scope)
  return json(await (projectId === undefined ? several(scope) : one(projectId)))
}

const Instructions = z.string().max(50_000)
// A stage key, name or kind; the server resolves it against the project's stages.
const Status = z.string().min(1).max(60)
/** An agent opens the files it is handed from disk: with STORAGE=s3, have them there first. */
const forAgent = <T>(request: Request, value: T) =>
  isAgent(request) ? uploads.ensureLocalFiles(value) : Promise.resolve(value)
const AgentName = z.string().min(1).max(40)
// Checked for http(s) where it is stored; null or '' clears it.
const PreviewUrl = z.string().max(500).nullable()
const TaskText = z.string().min(1).max(500)
// The tab of a ticket's feed a post goes to (main or agents); left out, the board picks it (features.tabOf).
const Tab = z.enum(FEED_TABS)
// A task blocked on the human, and what they must do (a reason only with blocked: true).
const TaskBlocked = {
  blocked: z.boolean().optional(),
  blockedReason: z.string().max(features.MAX_BLOCKED_REASON).optional(),
}
// A task, or a top-level task with the subtasks that go under it, either one maybe tagged blocked.
const NewTask = z.union([
  TaskText,
  z.object({ text: TaskText, subtasks: z.array(TaskText).optional(), ...TaskBlocked }),
])
// Speaking as one of the project's agents is how a connected agent delegates; the human speaks as themself.
const agentOnly = (request: Request) => {
  if (!isAgent(request)) throw new HttpError(403, 'only a connected agent posts as one of the project agents')
}
const SendBackReason = z.enum(SEND_BACK_REASONS, {
  error: `a send-back's reason is one of ${SEND_BACK_REASONS.join(', ')}`,
})
const SendBackCheck = z.enum(SEND_BACK_CHECKS, {
  error: `a send-back check is one of ${SEND_BACK_CHECKS.join(', ')}`,
})
/**
 * Refuses to put a text in the place of one its writer has not seen. `was` is what the page showed as saved when it
 * was sent; a caller that leaves it out (an agent) writes as before.
 */
function refuseUnseen(was: string | undefined, now: string, what: string) {
  if (was !== undefined && was !== now)
    throw new HttpError(
      409,
      `${what} changed since this page read them: look at them first`,
      'changed-meanwhile',
    )
}
const TicketPatch = z.object({
  title: z.string().min(1).max(200).optional(),
  body: z.string().max(50_000).optional(),
  status: Status.optional(),
  // Exactly low, mid, high or max; a lane created without one copies its parent's (features.ts createTicket).
  complexity: z.enum(COMPLEXITIES).optional(),
  // The workflow this ticket follows instead of its project's (a preset's id or one of the project's own
  // workflows, checked against the project when saved); null follows the project's again.
  workflowPreset: z.string().max(60).nullable().optional(),
  assignee: z.string().max(80).optional(),
  branch: z.string().max(200).optional(),
  baseBranch: z.string().max(200).optional(),
  repoId: z.number().int().optional(),
  // The project folder the ticket's work is in (one of its project's folders), or null for none.
  folderId: z.number().int().nullable().optional(),
  tags: z.array(z.string().max(MAX_TAG_LENGTH)).max(MAX_TAGS).optional(),
  prNumber: z.number().int().positive().nullable().optional(),
  // The tickets whose branches must be merged into this one's base before it can be done; replaces the list.
  needs: z.array(z.number().int()).max(50).optional(),
  // One need taken on and one taken off, against the list as it stands when the write lands (the ticket
  // page's way: a need another writer set meanwhile stays). Not with needs.
  needsAdd: z.array(z.number().int()).max(50).optional(),
  needsRemove: z.array(z.number().int()).max(50).optional(),
  // The repos its work spans, each with its branch (base, PR); the first is the primary, the one repoId,
  // branch, baseBranch and prNumber above are. Replaces the list; an empty one is refused, in the words
  // the rest of its checks use (ticketRepos.ts).
  repos: z
    .array(
      z.object({
        repoId: z.number().int(),
        branch: z.string().max(200).optional(),
        baseBranch: z.string().max(200).optional(),
        prNumber: z.number().int().positive().nullable().optional(),
      }),
    )
    .max(20)
    .optional(),
})
// A run of a repo, as the human or an agent configures it; runConfigProblem (src/lib/runs.ts) checks the rest.
const RunBody = z.object({
  name: z.string().max(200),
  type: z.string().max(20),
  install: z.string().max(5_000).optional(),
  build: z.string().max(5_000).optional(),
  start: z.string().max(5_000),
  env: z.record(z.string(), z.string()).optional(),
  port: z.number().int().nullable().optional(),
  healthPath: z.string().max(1_000).optional(),
  copyData: z.boolean().optional(),
})
/** An optional JSON body: none (or an empty one) is `{}`. */
const optionalJson = async <T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T>> =>
  (await request.clone().text()).trim() ? readJson(request, schema) : schema.parse({})

/** The test-only affordances answer on a test-mode board alone (`BOARD_ENV=test`); anywhere else, 404. */
export const testOnlyAllowed = (boardEnv: string) => boardEnv === 'test'

export const api = new ApiRouter()

api.get('/api/health', () => json({ ok: true }))
// `authOff` (test, or development with AUTH=off) puts a badge in the top bar: this is not the live board.
// `role` is human, orchestrator or worker; `parent` the name a sub-identity works under ('' for none).
api.get('/api/me', ({ request, actor }) => {
  const { role, parent } = callerInfo(request)
  return json({
    actor,
    agent: isAgent(request),
    role,
    parent,
    boardEnv: authMode().boardEnv,
    authOff: authMode().off,
    // The zone the board's days and report hours are kept in: a browser can be in another.
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    // The interface's language this person picked (Settings > Language), null until they do.
    language: isAgent(request) ? null : language.getLanguage(actor),
  })
})
// The person's own choices. Only the human has an interface: an agent is refused.
api.patch('/api/me', async ({ request, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human changes the interface language')
  const body = await readJson(request, z.object({ language: z.enum(LANGUAGES).nullable() }))
  return json({ language: language.setLanguage(actor, body.language) })
})
// The tools on this machine the board runs (git, gh, claude, node, pnpm): the last check, waiting for the
// one the server started with when it has not ended yet; POST checks them again.
api.get('/api/host-tools', async () => json(await readyHostTools()))
api.post('/api/host-tools/check', async () => json(await checkHostTools()))
// What agents left running on this machine and nobody has any more (leftovers.ts), and stopping some of it.
api.get('/api/leftovers', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human reads the leftover processes')
  return json(await leftovers.leftovers())
})
api.post('/api/leftovers/stop', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human stops leftover processes')
  const { items } = await readJson(request, leftovers.StopItems)
  return json(await leftovers.stopLeftovers(items))
})
// Every name the board has seen sign in: whether it is an agent or a human, its role as last seen
// (human, orchestrator, worker) and, for a sub-identity, the name it works under.
api.get('/api/actors', () => json(listActors()))
// Signing in with passkeys, signing out, and the devices section (authApi.ts).
authRoutes(api)

// --- the agent tokens Connect an agent makes, lists and revokes (tokens.ts): the human's alone ---
const TokenName = z
  .string()
  .trim()
  .regex(AGENT_TOKEN_NAME, 'name: a letter or digit, then letters, digits, ".", "_" or "-", 40 at most')
const tokensHumanOnly = (request: Request, what: string) => {
  if (isAgent(request)) throw new HttpError(403, `only the human ${what}`)
}
// The token itself is in this answer only: the board keeps its hash. An orchestrator unless the human asks
// for a worker: the token Connect an agent hands out is the one that runs and delegates.
api.post('/api/agent-tokens', async ({ request }) => {
  tokensHumanOnly(request, 'makes agent tokens')
  const { name, role } = await readJson(
    request,
    z.object({ name: TokenName, role: z.enum(AGENT_ROLES).default('orchestrator') }),
  )
  return json(tokens.mintAgentToken(name, role), 201)
})
api.get('/api/agent-tokens', ({ request }) => {
  tokensHumanOnly(request, 'lists agent tokens')
  return json(tokens.listAgentTokens())
})
// The human's call alone: an orchestrator also changes the projects' instructions; a worker does not.
api.patch('/api/agent-tokens/:id', async ({ request, params, actor }) => {
  tokensHumanOnly(request, "sets an agent token's role")
  const { role } = await readJson(request, z.object({ role: z.enum(AGENT_ROLES) }))
  return json(tokens.setAgentTokenRole(id(params), role, actor))
})
api.delete('/api/agent-tokens/:id', ({ request, params }) => {
  tokensHumanOnly(request, 'revokes agent tokens')
  tokens.revokeAgentToken(id(params))
  return new Response(null, { status: 204 })
})

// --- connecting agents: board settings, and the skill each CLI installs ---
api.get('/api/agent-setup', () => json(agents.agentSetup(repos.listRepos().map((r) => r.repoPath))))
// Whether OpenCode may run subagents from subagents: read again after the human edits its config.
api.post('/api/agent-setup/opencode-check', () =>
  json(checkOpencodeConfig(repos.listRepos().map((r) => r.repoPath))),
)
// Turns OpenCode's multilevel delegation on in its global config (Automatic mode): the human's alone, as it writes a
// file on this machine. The answer names the file and the reason when it could not change it.
api.post('/api/agent-setup/opencode-delegation', ({ request }) => {
  if (isAgent(request))
    throw new HttpError(403, 'only the human turns on OpenCode delegation on this machine')
  return turnOnOpencodeDelegation().then((r) => {
    // A later config document may set its own depth, which OpenCode reads instead: say so, rather than report success.
    const effective = checkOpencodeConfig(repos.listRepos().map((repo) => repo.repoPath))
    if (!r.reason && (!effective.set || effective.depth !== 2))
      return json({
        ...r,
        reason: `${r.file} ${r.changed ? 'is written' : 'already sets it'}, but OpenCode reads its depth as ${effective.depth} from ${effective.source}, so delegation is ${effective.set ? 'on' : 'off'} at that depth until that file is changed.`,
      })
    return json(r)
  })
})
// The board skill as a SKILL.md (no projects in it: agents call find_project); the install commands curl this.
api.get('/api/agent-setup/skill', ({ request, url }) => {
  const client = z.enum(AGENT_CLIENTS).catch('claude').parse(url.searchParams.get('client'))
  // transport=rest: the same skill for a session without the board's MCP tools, each tool's route in it.
  const transport = z.enum(agents.SKILL_TRANSPORTS).catch('mcp').parse(url.searchParams.get('transport'))
  // Fetched through the tailnet entrance, or asked for it (tailnet=1, the page's switch): the skill names the
  // board at the tailnet origin. tailnet=0 is the page's switch off: the local board even at the tailnet host.
  const entrance = servedEntrance()
  const host = request.headers.get('host')?.toLowerCase().replace(/:\d+$/, '')
  const asked = url.searchParams.get('tailnet')
  const tailnet = asked !== '0' && (asked === '1' || (entrance !== null && host === entrance.host))
  return new Response(agents.renderSkill(client, transport, agents.addressFor(tailnet)), {
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
  })
})
// The session skill (`/session`): the same text for every client, served as it is, no parameters.
api.get('/api/agent-setup/session-skill', () => {
  return new Response(agents.sessionSkill(), {
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
  })
})
// The golden rules skill (`/golden-rules`): the review bundle's own file, the same text for every client.
// The fixed steps of the agents that draw a chart, make a UI draft or write a project's map, as text.
api.get('/api/agent-setup/steps/:job', ({ params }) => {
  const job = STEP_JOBS.find((j) => j === params.job)
  if (!job) throw new HttpError(404, `no such steps: one of ${STEP_JOBS.join(', ')}`)
  return new Response(`${jobSteps(job)}\n`, { headers: { 'content-type': 'text/markdown; charset=utf-8' } })
})
api.get('/api/agent-setup/golden-rules-skill', () => {
  return new Response(agents.goldenRulesSkill(), {
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
  })
})
// The stdio MCP bridge (scripts/board-mcp.mjs) a cloud session saves as board-mcp.mjs and runs with node.
api.get('/api/agent-setup/board-mcp', () => {
  return new Response(agents.boardMcpBridge(), {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'content-disposition': 'attachment; filename="board-mcp.mjs"',
      'cache-control': 'no-store',
    },
  })
})
// The runtime beater (scripts/board-beat.mjs) a session saves as board-beat.mjs and wraps a long tool with.
api.get('/api/agent-setup/board-beat', () => {
  return new Response(agents.boardBeat(), {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'content-disposition': 'attachment; filename="board-beat.mjs"',
      'cache-control': 'no-store',
    },
  })
})
// The test-slot command (scripts/board-slot.mjs) a ticket agent saves as board-slot.mjs and takes its test slots with.
api.get('/api/agent-setup/board-slot', () => {
  return new Response(agents.boardSlot(), {
    headers: {
      'content-type': 'text/javascript; charset=utf-8',
      'content-disposition': 'attachment; filename="board-slot.mjs"',
      'cache-control': 'no-store',
    },
  })
})
// feature-review, review-queue, todo-review and their agents, as a tar to extract into ~/.claude.
api.get('/api/agent-setup/review-skills', ({ url }) => {
  if (url.searchParams.get('list') !== null) return json(agents.reviewBundlePaths())
  return new Response(new Uint8Array(agents.reviewBundle()), {
    headers: {
      'content-type': 'application/x-tar',
      'content-disposition': 'attachment; filename="review-skills.tar"',
      'cache-control': 'no-store',
    },
  })
})
// Whether ~/.claude and each repo's own .claude have that bundle as it is now: every repo, or ?projectId's.
api.get('/api/agent-setup/review-skills/status', async ({ url }) => {
  const pid = url.searchParams.get('projectId')
  const status = await agents.reviewSkillsStatus(pid === null ? undefined : intParam(pid, 'projectId'))
  return Response.json(status, { headers: { 'cache-control': 'no-store' } })
})
// One of those files as installed in ~/.claude, or in ?repoId's .claude, against as served: a git-style diff.
api.get('/api/agent-setup/review-skills/diff', async ({ url }) => {
  const file = url.searchParams.get('path')
  if (!file) throw new HttpError(400, 'path is required: one of the review skills files')
  const repo = url.searchParams.get('repoId')
  const diff = await agents.reviewSkillDiff(file, repo === null ? undefined : intParam(repo, 'repoId'))
  return Response.json(diff, { headers: { 'cache-control': 'no-store' } })
})
// A short-lived credential for the install lines, minted when one is copied: it downloads the board skill,
// the session skill and the review bundle, and reaches no other route (auth.ts admit). The human's alone.
api.post('/api/agent-setup/skill-token', ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human makes a skill download token')
  return json(skillTokens.mintSkillToken(), 201)
})
// Writes the skills on this machine, with node:fs, under the home the board runs as (the board skill) and
// CLAUDE_HOME (the review bundle): no shell, and the human's alone.
const InstallBody = z.object({
  client: z.enum(AGENT_CLIENTS).optional(),
  kind: z.enum(['skill', 'review-skills', 'all']),
  // The address the board skill names: the tailnet origin when true and one is served (agents.addressFor).
  tailnet: z.boolean().optional(),
})
api.post('/api/agent-setup/skill/install', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human installs the skills on this machine')
  const { client, kind, tailnet } = await readJson(request, InstallBody)
  if (kind === 'skill') {
    if (!client) throw new HttpError(400, 'client is required to install the board skill')
    return json(await agents.installSkillWithRules(client, undefined, agents.addressFor(tailnet)))
  }
  if (kind === 'all') {
    if (!client) throw new HttpError(400, 'client is required to install the skills')
    return json(await agents.installAllSkills(client, undefined, agents.addressFor(tailnet)))
  }
  return json(await agents.installReviewSkills())
})
// Registers the board's MCP server with the CLI the page picked (Connect step 1, Automatic mode), on this
// machine: the human's alone, since it writes the CLI's setup here and the token it mints is the agent's, named as
// the page's name field says.
api.post('/api/agent-setup/mcp/connect', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human connects the MCP server on this machine')
  const { client, name, tailnet } = await readJson(
    request,
    z.object({
      client: z.enum(AGENT_CLIENTS).default('claude'),
      name: TokenName,
      // The address the MCP server is registered at: the tailnet origin when true and one is served.
      tailnet: z.boolean().optional(),
    }),
  )
  return json(await connectMcp(client, name, agents.addressFor(tailnet)))
})
// The state of the board's MCP server and of the board skill in the CLI the page shows, on this machine: read
// only, so the page says what is set up before and after Connect and Install.
api.get('/api/agent-setup/status', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human reads the setup status of this machine')
  const client = z
    .enum(AGENT_CLIENTS)
    .catch('claude')
    .parse(new URL(request.url).searchParams.get('client') ?? 'claude')
  // The same address the page's commands carry: the tailnet origin when asked (tailnet=1) and served.
  const address = agents.addressFor(new URL(request.url).searchParams.get('tailnet') === '1')
  const [mcp, skill] = await Promise.all([
    mcpStatus(client, address),
    agents.boardSkillInstalled(client, undefined, address),
  ])
  return json({ mcp, skills: { installed: skill } })
})
api.get('/api/settings', () => json(agents.getSettings()))
api.patch('/api/settings', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human changes the settings')
  const body = await readJson(
    request,
    z.object({
      defaultAgent: z.enum(AGENT_CLIENTS).optional(),
      previewLimit: z.number().int().min(PREVIEW_LIMIT.min).max(PREVIEW_LIMIT.max).optional(),
      skillsTracking: z.enum(SKILLS_TRACKING).optional(),
    }),
  )
  return json(agents.updateSettings(body))
})

// --- bug and crash reports (bugReports.ts): the human's alone. Settings holds the switch and the preview; the
// Report a bug dialog sends what the person wrote. ---
const reportsHumanOnly = (request: Request) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human sends or changes bug and crash reports')
}
api.get('/api/reports/settings', ({ request }) => {
  reportsHumanOnly(request)
  return json(bugReports.reportsSettings())
})
api.patch('/api/reports/settings', async ({ request }) => {
  reportsHumanOnly(request)
  const body = await readJson(request, z.object({ enabled: z.boolean() }))
  return json(bugReports.setReportsEnabled(body.enabled))
})
api.post('/api/reports/preview', async ({ request }) => {
  reportsHumanOnly(request)
  const body = await readJson(
    request,
    z.object({
      kind: z.enum(['crash', 'bug']).optional(),
      title: z.string().max(200).optional(),
      message: z.string().max(2000).optional(),
    }),
  )
  return json(bugReports.previewBody(body))
})
api.post('/api/reports/bug', async ({ request }) => {
  reportsHumanOnly(request)
  const body = await readJson(
    request,
    z.object({
      title: z.string().trim().max(200).optional(),
      message: z.string().trim().min(1).max(2000),
    }),
  )
  return json(await bugReports.sendBugReport(body))
})

// --- the desktop app's updates (updates.ts): the human's alone, reading them included ---
const updatesHumanOnly = (request: Request, what: string) => {
  if (isAgent(request)) throw new HttpError(403, `only the human ${what}`)
}
api.get('/api/updates', async ({ request }) => {
  updatesHumanOnly(request, "sees the app's updates")
  return Response.json(await updatesState(), { headers: { 'cache-control': 'no-store' } })
})
api.post('/api/updates/check', async ({ request }) => {
  updatesHumanOnly(request, 'checks for updates')
  return json(await checkForUpdates())
})
// Download and install: the app downloads the offered release, checks its sha512 and installs it.
api.post('/api/updates/install', async ({ request }) => {
  updatesHumanOnly(request, 'installs updates')
  return json(await installUpdate())
})
api.patch('/api/updates/settings', async ({ request }) => {
  updatesHumanOnly(request, 'changes the update settings')
  const body = await readJson(
    request,
    z.object({ autoCheck: z.boolean().optional(), prereleases: z.boolean().optional() }).strict(),
  )
  return json(await changeUpdateSettings(body))
})

// --- projects ---
api.get('/api/projects', ({ request }) => json(projects.listProjectsWithStages(isAgent(request))))
api.post('/api/projects', async ({ request, actor }) => {
  const body = await readJson(
    request,
    z.object({
      name: z.string().trim().min(1).max(100),
      instructions: Instructions.optional(),
      kinds: ProjectKinds.optional(),
      principalKind: z.enum(KINDS).optional(),
    }),
  )
  // What the project is for decides which of the board is in use: the human's to choose, as the PATCH below.
  if (body.principalKind !== undefined && isAgent(request))
    throw new HttpError(403, 'only the human sets what the project is for')
  // Instructions it starts with are a change of them: the human's or an orchestrator's (as the PUT below).
  return json(
    projects.seenBy(projects.createProject(body, actor, callerInfo(request)), isAgent(request)),
    201,
  )
})
// Several projects or all (`/api/projects/3,7`): what each holds, `?page=` a menu page (nav.agents) whose
// hiding leaves a project out.
api.get('/api/projects/:id', ({ request, params, url }) =>
  scoped(
    params.id!,
    (projectId) => projects.getProjectFull(projectId, isAgent(request)),
    (scope) => {
      const page = url.searchParams.get('page')
      return projects.combinedProjects(
        pickProjects(scope, page ? query(z.enum(NAV_PAGES), page, 'page') : undefined),
      )
    },
  ),
)
// One page of the tags the project offers to filter by (the tag filter's list): `{tags, next}`.
api.get('/api/projects/:id/tags', ({ params, url }) => {
  const q = url.searchParams
  const num = (k: string) => (q.get(k) ? Number(q.get(k)) : undefined)
  const page = query(
    projects.TagsQuery,
    {
      q: q.get('q') ?? undefined,
      include: q.get('include') ?? undefined,
      cursor: q.get('cursor') ?? undefined,
      limit: num('limit'),
    },
    'query',
  )
  return scoped(
    params.id!,
    (projectId) => projects.projectTags(projectId, page),
    (scope) => projects.combinedTags(pickProjects(scope), page),
  )
})
// What a project is for: one or more of the kinds (`#/lib/kinds`), each once.
const ProjectKinds = z.array(z.enum(KINDS)).min(1).max(KINDS.length)
// The phases every new ticket of the project starts with; null goes back to the built-in list.
const DefaultPhases = z.array(z.string().trim().min(1).max(500)).max(20).nullable()
/** How long a layout save waits for its alert pass before it answers (the pass goes on after). */
const LAYOUT_PASS_BUDGET_MS = 3_000

api.patch('/api/projects/:id', async ({ request, params, actor }) => {
  const { instructionsWas, tagSuggestionsWas, ...body } = await readJson(
    request,
    z.object({
      name: z.string().trim().min(1).max(100).optional(),
      instructions: Instructions.optional(),
      // The instructions the page showed as it sent new ones: refused when they are others by now.
      instructionsWas: z.string().optional(),
      defaultPhases: DefaultPhases.optional(),
      tagSuggestions: projects.TagSuggestions.optional(),
      // The tags the page showed as it sent new ones: agents change them too.
      tagSuggestionsWas: z.array(z.string()).optional(),
      stallMinutes: z.number().int().min(STALL_MINUTES.min).max(STALL_MINUTES.max).optional(),
      waitingLongDays: z.number().int().min(WAITING_LONG_DAYS.min).max(WAITING_LONG_DAYS.max).optional(),
      layout: projects.LayoutBody.optional(),
      workStage: z.string().min(1).max(100).nullable().optional(),
      kinds: ProjectKinds.optional(),
      principalKind: z.enum(KINDS).optional(),
      resumeCommand: z
        .string()
        .max(RESUME_COMMAND_MAX)
        .refine((c) => resumeCommandProblem(c) === null, { message: 'the command is one line' })
        .optional(),
      resumeTimeoutMinutes: z.number().int().min(RESUME_TIMEOUT.min).max(RESUME_TIMEOUT.max).optional(),
    }),
  )
  // The command runs on this machine with the board user's rights: only the signed-in human writes it,
  // never an agent token, and no MCP tool sets it.
  if ((body.resumeCommand !== undefined || body.resumeTimeoutMinutes !== undefined) && isAgent(request))
    throw new HttpError(403, "only the human sets the project's resume command")
  // What the project is for decides which of the board is in use: the human's to choose.
  if ((body.kinds !== undefined || body.principalKind !== undefined) && isAgent(request))
    throw new HttpError(403, 'only the human sets what the project is for')
  if (body.stallMinutes !== undefined && isAgent(request))
    throw new HttpError(403, 'only the human sets when a ticket reads as stalled')
  if (body.waitingLongDays !== undefined && isAgent(request))
    throw new HttpError(403, 'only the human sets how long work may wait before it is listed')
  // They shape every new ticket of the project: agents change the phases of a ticket instead.
  if (body.defaultPhases !== undefined && isAgent(request))
    throw new HttpError(403, "only the human sets the project's default phases")
  // Where claiming puts a ticket is part of the stages, which are the human's.
  if (body.workStage !== undefined && isAgent(request))
    throw new HttpError(403, 'only the human sets the stage work starts in')
  // Which pages, cards and sections the human sees, and where: theirs to arrange.
  if (body.layout !== undefined && isAgent(request))
    throw new HttpError(403, "only the human sets the project's layout")
  // Instructions: the human's or an orchestrator's, with their history (as the PUT below).
  const projectId = id(params)
  if (body.instructions !== undefined)
    refuseUnseen(instructionsWas, projects.getProject(projectId).instructions, 'the instructions')
  if (body.tagSuggestions !== undefined)
    refuseUnseen(
      tagSuggestionsWas?.join('\n'),
      projects.getProject(projectId).tagSuggestions.join('\n'),
      'the tag suggestions',
    )
  const saved = projects.updateProject(projectId, body, actor, callerInfo(request))
  // A layout save reaches the alerts at once: a menu page it hides resolves its rows, and one it shows
  // again starts them as new, not at the evaluator's next run up to a minute later. Each check is
  // time-boxed; the save stands whatever the run does.
  // The needs-you summary kept from an earlier check would still count what the save hid: it is dropped first.
  if (body.layout !== undefined) {
    clearSummaries()
    // The save answers within a budget: a pass still running after it finishes in the background.
    let budget: NodeJS.Timeout | undefined
    const pass = evaluateAlerts({ projectId }).catch((err) =>
      console.error('alerts:', err instanceof Error ? err.message : err),
    )
    await Promise.race([
      pass,
      new Promise<void>((resolve) => (budget = setTimeout(resolve, LAYOUT_PASS_BUDGET_MS))),
    ])
    clearTimeout(budget)
  }
  return json(projects.seenBy(saved, isAgent(request)))
})

// --- the project's workflow (src/server/workflow.ts): read by everyone, changed by the human or an orchestrator ---
// Who may change it, before anything is read: the human, or an orchestrator (a worker is refused).
const workflowWriter = (request: Request) => {
  const who = callerInfo(request)
  assertMayChangeWorkflow(who)
  return who
}
// Every preset with its saved tweaks and its steps as a tree, and the active one.
api.get('/api/projects/:id/workflow', ({ params }) => json(workflow.workflowOverview(id(params))))
// What a ticket's agent follows (the ticket's own preset, else the project's, for its complexity), with the text.
// With no ticket, `preset` and `complexity` pick what to show (the Workflow page's "What agents read").
api.get('/api/projects/:id/workflow/effective', ({ params, url }) => {
  const ticketId = url.searchParams.get('ticketId')
  return json(
    workflow.effectiveWorkflow(id(params), ticketId ? intParam(ticketId, 'ticketId') : null, {
      preset: url.searchParams.get('preset'),
      complexity: url.searchParams.get('complexity'),
    }),
  )
})
// Every change an orchestrator made to the project's workflow (or a ticket's), newest first.
api.get('/api/projects/:id/workflow/changes', ({ params }) =>
  json(workflowHistory.listWorkflowChanges(id(params))),
)
api.put('/api/projects/:id/workflow', async ({ request, params }) => {
  const who = workflowWriter(request)
  const body = await readJson(request, z.object({ preset: z.string().max(40) }))
  return json(workflow.setActivePreset(id(params), body.preset, who))
})
// The tag map: which workflow a ticket follows by its tags when it names none of its own. Agents set it (the
// set_workflow_tags tool); the body is a patch ({tags: {tag: workflow id | null}}) and nothing else is accepted.
api.put('/api/projects/:id/workflow-tags', async ({ request, params }) => {
  // The tag map is the software workflow's: an agent gets the software-only refusal the workflow routes give a project
  // with no software kind (the human may keep the map of such a project).
  if (isAgent(request) && !hasGitSide(projects.getProject(id(params)).kinds))
    throw new HttpError(400, workflow.WORKFLOW_SOFTWARE_ONLY)
  const who = workflowWriter(request)
  // The tags are checked whole by the workflow module (a record schema would drop a key such as __proto__ before the check).
  const body = await readJson(request, z.object({ tags: z.unknown() }).strict())
  return json(workflow.setWorkflowTags(id(params), body, who))
})
// The project's own workflows: duplicate a workflow ({name, from}), rename one ({name}) or delete one.
api.post('/api/projects/:id/workflow/custom', async ({ request, params }) => {
  const who = workflowWriter(request)
  const body = await readJson(request, z.unknown())
  return json(workflow.createCustom(id(params), body, who), 201)
})
api.patch('/api/projects/:id/workflow/custom/:workflowId', async ({ request, params }) => {
  const who = workflowWriter(request)
  const body = await readJson(request, z.unknown())
  return json(workflow.renameCustom(id(params), params.workflowId!, body, who))
})
api.delete('/api/projects/:id/workflow/custom/:workflowId', ({ request, params }) => {
  const who = workflowWriter(request)
  return json(workflow.deleteCustom(id(params), params.workflowId!, who))
})
// Replaces that workflow's saved tweaks ({order?, steps?, agents?, rounds?}); the others keep theirs. A custom
// workflow's `order` is its list of steps: leave a step out to remove it, name a new kind to add it. An
// orchestrator may do it to a custom workflow only: a preset's steps are the human's.
api.put('/api/projects/:id/workflow/:preset', async ({ request, params }) => {
  const who = workflowWriter(request)
  const body = await readJson(request, z.unknown())
  return json(workflow.saveTweaks(id(params), params.preset!, body, who))
})
// A preset back to as shipped (nothing to reset is not an error), a custom workflow back to how it was made.
// The human's alone (resetTweaks refuses the rest).
api.delete('/api/projects/:id/workflow/:preset', ({ request, params }) =>
  json(workflow.resetTweaks(id(params), params.preset!, callerInfo(request))),
)
// Only the human settles an orchestrator's change of the workflow: reviewed (keep it), or the workflow put back.
const humanSettlesWorkflow = (request: Request) => {
  if (isAgent(request))
    throw new HttpError(403, "only the human reviews or reverts a change of the project's workflow")
}
api.post('/api/workflow/changes/:id/review', ({ request, params, actor }) => {
  humanSettlesWorkflow(request)
  return json(workflowHistory.reviewWorkflowChange(id(params), actor))
})
api.post('/api/workflow/changes/:id/revert', ({ request, params, actor }) => {
  humanSettlesWorkflow(request)
  return json(workflowHistory.revertWorkflowChange(id(params), actor))
})

// --- the project's instructions: changed by the human or an orchestrator, every change kept ---
api.put('/api/projects/:id/instructions', async ({ request, params }) => {
  const body = await readJson(request, z.object({ instructions: Instructions }))
  return json(instructions.setInstructions(id(params), body.instructions, callerInfo(request)))
})
// Every change, newest first.
api.get('/api/projects/:id/instructions/changes', ({ params }) =>
  json(instructions.listInstructionChanges(id(params))),
)
api.get('/api/instructions/changes/:id', ({ params }) => json(instructions.getInstructionChange(id(params))))
// Only the human settles a change: reviewed (keep it), or the instructions put back as they were.
const humanReviews = (request: Request) => {
  if (isAgent(request))
    throw new HttpError(403, "only the human reviews or reverts a change of the project's instructions")
}
api.post('/api/instructions/changes/:id/review', ({ request, params, actor }) => {
  humanReviews(request)
  return json(instructions.reviewInstructionChange(id(params), actor))
})
api.post('/api/instructions/changes/:id/revert', ({ request, params, actor }) => {
  humanReviews(request)
  return json(instructions.revertInstructionChange(id(params), actor))
})
api.delete('/api/projects/:id', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human deletes a project')
  await projects.deleteProject(id(params), actor)
  return json({ ok: true })
})

// --- stages (the board's columns); laid out by the human, read by everyone via the project ---
const StageBody = z.object({
  name: z.string().trim().min(1).max(40),
  kind: z.enum(STAGE_KINDS),
  color: z.enum(STAGE_COLORS).optional(),
})
const humanOnly = (request: Request) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human lays out the stages')
}
api.get('/api/projects/:id/stages', ({ params }) => {
  const pid = id(params)
  projects.getProject(pid)
  // The count a removal of the stage goes by (its PR tickets move too), so the page asks where they go.
  const counts = stages.stageCounts(pid, { prTickets: true })
  return json(stages.listStages(pid).map((s) => ({ ...s, tickets: counts[s.key] ?? 0 })))
})
api.post('/api/projects/:id/stages', async ({ request, params, actor }) => {
  humanOnly(request)
  projects.getProject(id(params))
  return json(stages.createStage(id(params), await readJson(request, StageBody), actor), 201)
})
// Body: every stage id of the project, in the new order.
api.put('/api/projects/:id/stages/order', async ({ request, params, actor }) => {
  humanOnly(request)
  const body = await readJson(request, z.object({ ids: z.array(z.number().int()) }))
  return json(stages.reorderStages(id(params), body.ids, actor))
})
api.patch('/api/projects/:id/stages/:stageId', async ({ request, params, actor }) => {
  humanOnly(request)
  const body = await readJson(request, StageBody.partial())
  return json(stages.updateStage(id(params), id(params, 'stageId'), body, actor))
})
// ?moveTo=<key> is where its tickets go; required when it has any. Into a done stage, ?force=1 moves
// tickets whose needs are not merged yet.
api.delete('/api/projects/:id/stages/:stageId', async ({ request, params, url, actor }) => {
  humanOnly(request)
  await needs.removeStage(
    id(params),
    id(params, 'stageId'),
    { moveTo: url.searchParams.get('moveTo') ?? undefined, force: url.searchParams.get('force') === '1' },
    actor,
  )
  return json({ ok: true })
})

// --- the project's agents (personas a connected agent delegates to) ---
const AgentBody = z.object({
  name: AgentName,
  instructions: Instructions.optional(),
  // For the orchestrator: when to delegate to this agent, what to give it, what comes back.
  delegation: Instructions.optional(),
  // How a run of it reports back: the template it fills in after each run (the common part when left out).
  reportTemplate: Instructions.optional(),
  // An upload from POST /api/uploads, shown as the agent's picture.
  avatarId: z.number().int().nullable().optional(),
  // The toy it shows while it has no picture; left out, a new agent gets one the project's others do not have.
  character: z.enum(CHARACTERS).optional(),
})
const humanAgents = (request: Request) => {
  if (isAgent(request)) throw new HttpError(403, "only the human edits the project's agents")
}
api.get('/api/projects/:id/agents', ({ params }) => {
  projects.getProject(id(params))
  return json(projectAgents.listAgents(id(params)))
})
api.post('/api/projects/:id/agents', async ({ request, params, actor }) => {
  humanAgents(request)
  return json(projectAgents.createAgent(id(params), await readJson(request, AgentBody), actor), 201)
})
// The default agents (the build and review cycle); the ones the project already has are kept.
api.post('/api/projects/:id/agents/defaults', ({ request, params, actor }) => {
  humanAgents(request)
  projects.getProject(id(params))
  return json(addDefaultAgents(id(params), actor), 201)
})
api.patch('/api/agents/:id', async ({ request, params, actor }) => {
  humanAgents(request)
  return json(projectAgents.updateAgent(id(params), await readJson(request, AgentBody.partial()), actor))
})
// Its reserved tickets become shared and unassigned.
api.delete('/api/agents/:id', ({ request, params, actor }) => {
  humanAgents(request)
  projectAgents.deleteAgent(id(params), actor)
  return json({ ok: true })
})

// --- the project's map: where its pages, parts, styles and texts are, for an agent making a UI draft ---
api.get('/api/projects/:id/map', ({ params }) => json(getProjectMap(id(params))))
api.put('/api/projects/:id/map', async ({ request, params }) =>
  json(
    setProjectMap(
      id(params),
      await readJson(request, z.object({ body: z.string().max(100_000), was: z.string().nullish() })),
      callerInfo(request),
    ),
  ),
)

// --- the project's notes: short facts the human and its agents must not rediscover ---
// The human and any agent add one; a note's author, an orchestrator or the human changes or removes it.
const NoteBody = z.object({ label: z.string(), body: z.string() })
const NotePatch = z.object({
  label: z.string().optional(),
  body: z.string().optional(),
  // Above the unpinned notes (true) or back after them (false); the board keeps the position.
  pinned: z.boolean().optional(),
  // The note the page showed as it sent the new text: refused when it is another by now.
  was: NoteBody.optional(),
})
api.get('/api/projects/:id/notes', ({ params }) =>
  scoped(params.id!, notes.listNotes, (scope) => notes.combinedNotes(pickProjects(scope))),
)
api.post('/api/projects/:id/notes', async ({ request, params }) =>
  json(notes.createNote(id(params), await readJson(request, NoteBody), callerInfo(request)), 201),
)
api.patch('/api/projects/:id/notes/:noteId', async ({ request, params }) => {
  const { was, ...change } = await readJson(request, NotePatch)
  const [projectId, noteId] = [id(params), id(params, 'noteId')]
  const now = was && notes.listNotes(projectId).find((note) => note.id === noteId)
  if (was && now) {
    refuseUnseen(was.label, now.label, "the note's words")
    refuseUnseen(was.body, now.body, "the note's words")
  }
  return json(notes.updateNote(projectId, noteId, change, callerInfo(request)))
})
api.delete('/api/projects/:id/notes/:noteId', ({ request, params }) => {
  notes.deleteNote(id(params), id(params, 'noteId'), callerInfo(request))
  return json({ ok: true })
})

// --- repos ---
// This page's routes are the human's: an agent adds a repo to its ticket's project (POST
// /api/tickets/:id/repos) and changes or removes one of its own project's (below, under the project),
// never across projects. An orchestrator also moves a repo to another project (PATCH here).
const humanRepos = (request: Request) => {
  if (isAgent(request))
    throw new HttpError(
      403,
      "this is the human's route: an agent adds a repo with POST /api/tickets/:id/repos and changes or removes its project's with PATCH or DELETE /api/projects/:id/repos/:repoId",
    )
}
api.get('/api/repos', () => json(repos.listRepos()))
api.post('/api/repos', async ({ request, actor }) => {
  humanRepos(request)
  const body = await readJson(
    request,
    z.object({
      projectId: z.number().int().optional(),
      projectName: z.string().trim().min(1).max(100).optional(),
      name: z.string().max(100).optional(),
      repoPath: z.string().min(1),
      baseBranch: z.string().max(200).optional(),
    }),
  )
  return json(await repos.createRepo(body, actor), 201)
})
api.patch('/api/repos/:id', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      projectId: z.number().int().optional(),
      name: z.string().min(1).max(100).optional(),
      repoPath: z.string().min(1).optional(),
      baseBranch: z.string().max(200).optional(),
    }),
  )
  // A move takes the repo's tickets with it, under another project's instructions: a worker asks.
  const moves = body.projectId !== undefined && body.projectId !== repos.getRepo(id(params)).projectId
  if (moves) {
    const who = callerInfo(request, actor)
    if (who.role === 'worker')
      throw new HttpError(
        403,
        `only an orchestrator or the human moves a repo to another project: ask your orchestrator or the human (you are ${who.name}, a worker)`,
      )
  }
  // An orchestrator moves a repo and nothing more: the rest of the patch is the human's.
  const changes = body.name !== undefined || body.repoPath !== undefined || body.baseBranch !== undefined
  if (!moves || changes) humanRepos(request)
  return json(await repos.updateRepo(id(params), body, actor))
})
api.delete('/api/repos/:id', async ({ request, params, actor }) => {
  humanRepos(request)
  await repos.deleteRepo(id(params), actor)
  return json({ ok: true })
})
// An agent's own: the repos of one project, named by the project in the path (another project's repo is a 403).
const RepoPatch = z.object({
  name: z.string().min(1).max(100).optional(),
  repoPath: z.string().min(1).max(1000).optional(),
  githubRepo: z.string().min(1).max(200).optional(),
  baseBranch: z.string().max(200).optional(),
})
api.patch('/api/projects/:id/repos/:repoId', async ({ request, params, actor }) =>
  json(await repos.editRepo(id(params), id(params, 'repoId'), await readJson(request, RepoPatch), actor)),
)
api.delete('/api/projects/:id/repos/:repoId', async ({ params, actor }) =>
  json(await repos.deleteRepoIn(id(params), id(params, 'repoId'), actor)),
)
// --- folders: the plain folders of a project with no software kind, named by the project in the path ---
// The project's GET (`folders`) lists them; a ticket names one with its folderId.
const FolderBody = z.object({ name: z.string().max(200), path: z.string().max(1000) })
const FolderPatch = z.object({ name: z.string().max(200).optional(), path: z.string().max(1000).optional() })
api.post('/api/projects/:id/folders', async ({ request, params, actor }) =>
  json(projectFolders.createFolder(id(params), await readJson(request, FolderBody), actor), 201),
)
api.patch('/api/projects/:id/folders/:folderId', async ({ request, params, actor }) =>
  json(
    projectFolders.updateFolder(
      id(params),
      id(params, 'folderId'),
      await readJson(request, FolderPatch),
      actor,
    ),
  ),
)
api.delete('/api/projects/:id/folders/:folderId', ({ params, actor }) =>
  json(projectFolders.deleteFolder(id(params), id(params, 'folderId'), actor)),
)
// --- runs: what the board starts from a ticket's worktree of a repo (previews and jobs) ---
// A repo's runs, in order: anyone signed in reads and writes them (an agent too: the MCP add_run,
// update_run and delete_run do the same), each write in the project's activity under the caller's name.
api.get('/api/repos/:id/runs', ({ params }) => json(runConfig.listRunConfigs(id(params))))
api.post('/api/repos/:id/runs', async ({ request, params, actor }) => {
  const body = await readJson(request, RunBody)
  return json(
    runConfig.createRunConfig(id(params), body as Parameters<typeof runConfig.createRunConfig>[1], actor),
    201,
  )
})
// Body: every run id of the repo, in the new order.
api.put('/api/repos/:id/runs/order', async ({ request, params, actor }) => {
  const body = await readJson(request, z.object({ ids: z.array(z.number().int()) }))
  return json(runConfig.reorderRunConfigs(id(params), body.ids, actor))
})
api.patch('/api/runs/:id', async ({ request, params, actor }) => {
  const body = await readJson(request, RunBody.partial())
  return json(
    runConfig.updateRunConfig(id(params), body as Parameters<typeof runConfig.updateRunConfig>[1], actor),
  )
})
// Whatever runs of it stops first.
api.delete('/api/runs/:id', ({ params, actor }) => {
  removeRunConfig(id(params), actor)
  return json({ ok: true })
})

// Local branches of any checkout, so the new-repo dialog can offer them before the repo is registered.
api.get('/api/branches', async ({ url }) => {
  const repoPath = url.searchParams.get('path') ?? ''
  assertRepo(repoPath)
  return json(await listBranches(repoPath))
})
api.get('/api/repos/:id/branches', async ({ params }) =>
  json(await listBranches(repos.getRepo(id(params)).repoPath)),
)
// Subfolders of a folder on the board's machine (default: home), for the folder pickers. The human's alone:
// names and flags only. `hidden=1` adds the dot folders.
api.get('/api/fs/dirs', ({ request, url }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human browses folders on this machine')
  return json(
    listDirs(url.searchParams.get('path') ?? undefined, { hidden: url.searchParams.get('hidden') === '1' }),
  )
})
// One new folder inside a writable folder of the board's machine: the human's alone.
api.post('/api/fs/dirs', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human creates folders here')
  const { parent, name } = await readJson(request, z.object({ parent: z.string(), name: z.string() }))
  return json(createDir(parent, name), 201)
})

// --- PR queue ---
api.get('/api/projects/:id/prs', ({ params, url }) => {
  const refresh = url.searchParams.get('refresh') === '1'
  return scoped(
    params.id!,
    (projectId) => prs.listPrs(projectId, { refresh }),
    (scope) => prs.combinedPrs(pickProjects(scope, 'nav.prs'), { refresh }),
  )
})
api.patch('/api/prs/:id', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ hold: z.boolean(), holdNote: z.string().max(2000).default('') }),
  )
  return json(prs.setPrHold(id(params), body.hold, body.holdNote, actor))
})

// --- ongoing features ---
// ?parent=root for the top level, ?parent=<ticketId> for one ticket's lanes; all tickets otherwise.
// ?tag= keeps the ones carrying that tag, ?status=todo,blocked those stages, ?assignee= one name (empty for
// unassigned), ?q= text found (any casing) in the ticket's #id, title, instructions or thread (its posts and the
// replies under them): those found by name (#id, title) first, then the rest, each row with `match` (where) and
// `snippet` (the words around a content hit). Archived tickets are left out; ?archived=include adds them,
// ?archived=only lists just those. One column's rows (same stage, same parent) come in its order: placed first
// (`rank`; null: not placed), then last updated first.
api.get('/api/projects/:id/tickets', async ({ params, url }) => {
  const q = url.searchParams
  const parent = q.get('parent')
  const parentId = parent === null ? undefined : parent === 'root' ? null : intParam(parent, 'parent')
  const status = q.get('status')
  const archived = q.get('archived')
  const filter = {
    parentId,
    tag: q.get('tag') ?? undefined,
    status: status ? query(z.array(Status), status.split(','), 'status') : undefined,
    assignee: q.get('assignee') ?? undefined,
    q: q.get('q') ?? undefined,
    archived: archived ? query(z.enum(['include', 'only']), archived, 'archived') : undefined,
  }
  return scoped(
    params.id!,
    (projectId) => needs.ticketRows(projectId, filter),
    (scope) => needs.combinedTicketRows(pickProjects(scope), filter),
  )
})
api.post('/api/projects/:id/tickets', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    TicketPatch.extend({
      title: z.string().min(1).max(200),
      tasks: z.array(NewTask).optional(),
      parentId: z.number().int().optional(),
      attachmentIds: z.array(z.number().int()).optional(),
      // Start with the project's default phases: a top-level ticket does unless false, a lane only if true.
      defaultPhases: z.boolean().optional(),
    }),
  )
  return json(
    await needs.newTicket(id(params), body, actor, { agent: isAgent(request), who: callerInfo(request) }),
    201,
  )
})
// Makes existing tickets the lanes of one parent (an existing ticket, or a new one with a title): 201
// when the call creates the parent, else 200. Returns the parent.
api.post('/api/projects/:id/tickets/merge', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      parentId: z.number().int().optional(),
      title: z.string().min(1).max(200).optional(),
      body: z.string().max(50_000).optional(),
      status: z.string().optional(),
      complexity: z.enum(COMPLEXITIES).optional(),
      tags: z.array(z.string()).optional(),
      ticketIds: z.array(z.number().int()).min(1),
    }),
  )
  return json(
    needs.mergeTickets({ projectId: id(params), ...body }, actor, { agent: isAgent(request) }),
    body.title === undefined ? 200 : 201,
  )
})
// ?lanes=1 folds the lanes' updates into the feed.
api.get('/api/tickets/:id', async ({ request, params, url }) =>
  json(
    await forAgent(
      request,
      await needs.ticketView(id(params), { laneUpdates: url.searchParams.get('lanes') === '1' }),
    ),
  ),
)
// An agent cannot reassign a ticket reserved for one of the project's agents; the human can. A move to a
// done stage is a 409 (code: needs) while what it needs is not merged; force: true is the human's way past.
// position (1-based) places it in its stage's column, the new stage's when status comes with it. beside names
// the card a drop on the board was right above or below: it goes there though the column has changed since.
api.patch('/api/tickets/:id', async ({ request, params, actor }) => {
  const { bodyWas, ...change } = await readJson(
    request,
    TicketPatch.extend({
      force: z.boolean().optional(),
      position: z.number().int().positive().optional(),
      beside: z.object({ ticketId: z.number().int(), side: z.enum(['above', 'below']) }).optional(),
      // The human's reason for a move from a review stage back to work (a send-back); with any other move a 400.
      sendBackReason: SendBackReason.optional(),
      // The instructions the page showed as it sent new ones: refused when they are others by now.
      bodyWas: z.string().optional(),
    }),
  )
  if (change.body !== undefined)
    refuseUnseen(bodyWas, features.getTicket(id(params)).body, 'the instructions')
  return json(
    await needs.changeTicket(id(params), change, actor, {
      agent: isAgent(request),
      who: callerInfo(request),
    }),
  )
})
// The reason of one of the ticket's send-backs, the human's pick (null clears it); any other value is a 400.
api.put('/api/tickets/:id/send-backs/:sendBackId', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human gives a send-back its reason')
  const body = await readJson(request, z.object({ reason: SendBackReason.nullable() }))
  return json(stageHistory.setSendBackReason(id(params), id(params, 'sendBackId'), body.reason, actor))
})
// Whether the last intent check and the last review round had flagged the point of a send-back (flagged
// with the reference to the finding, not-flagged, null to clear), recorded by the human or a connected
// agent, never by a delegated sub-identity (X-Agent-Name).
api.put('/api/tickets/:id/send-backs/:sendBackId/checks', async ({ request, params, actor }) => {
  if (callerInfo(request).parent !== '')
    throw new HttpError(403, "only the session that talks to the human records a send-back's checks")
  const body = await readJson(
    request,
    z.object({
      intent: SendBackCheck.nullable().optional(),
      intentRef: z.string().max(500).optional(),
      review: SendBackCheck.nullable().optional(),
      reviewRef: z.string().max(500).optional(),
    }),
  )
  return json(stageHistory.setSendBackChecks(id(params), id(params, 'sendBackId'), body, actor))
})
// The orchestrator's relay of the human's send-back given in the chat: only a connected agent, never as
// one of the project's agents nor as a sub-identity (features.relaySendBack checks these).
api.post('/api/tickets/:id/send-backs/relay', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      status: Status.optional(),
      reason: SendBackReason,
      words: z.string().trim().min(1).max(5_000),
      as: AgentName.optional(),
    }),
  )
  return json(
    features.relaySendBack(id(params), body, actor, {
      agent: isAgent(request),
      delegated: callerInfo(request).parent !== '',
    }),
  )
})
// Per week over the last `weeks` (default 8, 1 to 26): tickets handed off to review, sent back by reason,
// the share of the defect and misread send-backs the intent check or review had flagged, and the review
// rounds and working hours per handed-off ticket.
api.get('/api/projects/:id/send-back-stats', ({ params, url }) => {
  const weeks = Number(url.searchParams.get('weeks') ?? 8)
  if (!Number.isInteger(weeks) || weeks < 1 || weeks > 26)
    throw new HttpError(400, 'weeks is a whole number from 1 to 26')
  return json(sendBackStats(id(params), { weeks }))
})
// Files for the instructions: uploads (POST /api/uploads) bound to the ticket.
api.post('/api/tickets/:id/attachments', async ({ request, params, actor }) => {
  const body = await readJson(request, z.object({ attachmentIds: z.array(z.number().int()).min(1) }))
  return json(features.attachToTicket(id(params), body.attachmentIds, actor), 201)
})
api.delete('/api/tickets/:id/attachments/:attachmentId', async ({ params, actor }) => {
  await features.removeTicketFile(id(params), id(params, 'attachmentId'), actor)
  return json({ ok: true })
})
// ?keepLanes=1 moves the lanes up a level instead of deleting them.
api.delete('/api/tickets/:id', async ({ params, url, actor }) => {
  await features.deleteTicket(id(params), actor, { keepLanes: url.searchParams.get('keepLanes') === '1' })
  return json({ ok: true })
})
// The ticket's decision chart (decisionCharts.ts): agents and the human write it, only the human approves it.
const Box = z.object({ id: z.string().min(1).max(40).optional(), title: z.string().max(1_000) })
const ChartBody = z.object({
  boxes: z
    .array(
      z.union([z.string().max(1_000), Box.extend({ no: z.union([z.string().max(1_000), Box]).nullish() })]),
    )
    .max(200),
  version: z.number().int().min(0).optional(),
  screen: z.boolean().optional(),
})
api.get('/api/tickets/:id/chart', ({ params }) => json(charts.readChart(id(params))))
api.put('/api/tickets/:id/chart', async ({ request, params }) =>
  json(charts.saveChart(id(params), await readJson(request, ChartBody), callerInfo(request))),
)
api.post('/api/tickets/:id/chart/undo', ({ request, params }) =>
  json(charts.undoChart(id(params), callerInfo(request))),
)
api.post('/api/tickets/:id/chart/seen', async ({ request, params }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human looks at the chart: an agent reads it')
  const body = await readJson(request, z.object({ version: z.number().int().min(0) }))
  return json(charts.seeChart(id(params), body.version))
})
api.put('/api/tickets/:id/chart/approval', async ({ request, params }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human approves')
  const body = await readJson(
    request,
    z.union([
      z.object({
        approved: z.literal(true),
        version: z.number().int().min(1),
        draftAt: z.string().nullable(),
      }),
      z.object({ approved: z.literal(false) }),
    ]),
  )
  const caller = callerInfo(request)
  return json(
    body.approved
      ? charts.approveChart(id(params), body, caller)
      : charts.withdrawApproval(id(params), caller),
  )
})
api.post('/api/tickets/:id/chart/ask', async ({ request, params }) => {
  const body = await readJson(request, z.object({ for: z.enum(['chart', 'draft']) }))
  return json(charts.askForChart(id(params), body.for, callerInfo(request)))
})
api.post('/api/tickets/:id/chart/skip-draft', ({ request, params }) =>
  json(charts.skipDraft(id(params), callerInfo(request))),
)
api.post('/api/tickets/:id/ui-draft/start', ({ request, params }) => {
  agentOnly(request)
  return json(charts.startUiDraft(id(params), callerInfo(request)))
})
api.put('/api/tickets/:id/ui-draft', async ({ request, params }) => {
  agentOnly(request)
  const body = await readJson(
    request,
    z.object({
      state: z.enum(['ready', 'failed']),
      version: z.number().int().min(1).optional(),
      page: z.string().max(500).optional(),
      reason: z.string().max(300).optional(),
    }),
  )
  return json(charts.reportUiDraft(id(params), body, callerInfo(request)))
})
// Approval is the human's: agents read approvedAt/approvedBy on the ticket but cannot set them.
// A lane has none (409): its stage is the call.
api.put('/api/tickets/:id/approval', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human approves')
  // approved, disapproved (which cancels the ticket), or null to take the call back; reopenTo is the
  // stage a taken-back disapproval returns to (an undo passes the one it had), the stage new tickets start in otherwise.
  const body = await readJson(
    request,
    z.object({
      verdict: z.enum(['approved', 'disapproved']).nullable(),
      reopenTo: Status.optional(),
      // The human's reason when taking an approval back into work is a send-back (approved → review).
      sendBackReason: SendBackReason.optional(),
      // Approving a PR review moves it to done: past needs not merged yet, as with PATCH.
      force: z.boolean().optional(),
    }),
  )
  return json(
    await needs.judgeTicket(id(params), body.verdict, actor, {
      reopenTo: body.reopenTo,
      force: body.force,
      sendBackReason: body.sendBackReason,
    }),
  )
})
// Assigns the ticket to the caller (or, with `as`, to the project agent the caller works it as) and starts
// it; 409 when it is reserved for another of the project's agents.
// The archive is the human's, like the board's layout: finished tickets come off the board, lanes with them.
// An agent can only ask for it (archive-request, below), and the human confirms.
const humanArchive = (request: Request) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human archives and restores tickets')
}
// Every top-level ticket in one done or cancelled stage (status: its key, name or kind). Over several projects,
// exactly the tickets given, by project with the stage each was counted in.
api.post('/api/projects/:id/tickets/archive', async ({ request, params, actor }) => {
  humanArchive(request)
  const Ids = z.array(z.number().int())
  return scoped(
    params.id!,
    async (projectId) => {
      const body = await readJson(request, z.object({ status: Status, ids: Ids.optional() }))
      return features.archiveStage(projectId, body.status, actor, body.ids)
    },
    async (scope) => {
      const Part = z.object({ projectId: z.number().int(), status: Status, ids: Ids })
      const body = await readJson(request, z.object({ parts: z.array(Part).min(1) }))
      return features.archiveStages(pickProjects(scope), body.parts, actor)
    },
  )
})
// One top-level ticket in a done or cancelled stage; its page keeps working.
api.post('/api/tickets/:id/archive', ({ request, params, actor }) => {
  humanArchive(request)
  return json(features.archiveTicket(id(params), actor))
})
api.post('/api/tickets/:id/restore', ({ request, params, actor }) => {
  humanArchive(request)
  return json(features.restoreTicket(id(params), actor))
})
// An agent asks the human to archive finished top-level tickets of the project: a decision card (Archive /
// Keep) on the first one; they are archived only once the human answers Archive.
api.post('/api/projects/:id/tickets/archive-request', async ({ request, params, actor }) => {
  if (!isAgent(request)) throw new HttpError(403, 'the human archives tickets directly; agents ask here')
  const body = await readJson(
    request,
    z.object({
      ticketIds: z.array(z.number().int()).min(1).max(features.MAX_ARCHIVE_REQUEST),
      as: AgentName.optional(),
    }),
  )
  return json(features.requestArchive(body.ticketIds, { as: body.as, projectId: id(params) }, actor), 201)
})
// An agent adds a repo to the project of this ticket, at once, once the checkout passes the checks.
// /repo-request is the route's older name.
const addRepo: Handler = async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      name: z.string().min(1).max(100),
      repoPath: z.string().min(1).max(1000),
      githubRepo: z.string().min(1).max(200),
      baseBranch: z.string().max(200).optional(),
      as: AgentName.optional(),
    }),
  )
  return json(await features.addProjectRepo(id(params), body, actor), 201)
}
api.post('/api/tickets/:id/repos', addRepo)
api.post('/api/tickets/:id/repo-request', addRepo)
// Moves the ticket onto another repo of its project, at once; its base branch becomes that repo's unless given.
api.put('/api/tickets/:id/repo', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ repoId: z.number().int(), baseBranch: z.string().max(200).optional() }),
  )
  return json(features.setTicketRepo(id(params), body, actor, { agent: isAgent(request) }))
})
// Assigns the ticket to the caller (or, with `as`, to the project agent the caller works it as) and
// starts it. Answers with the ticket row; the summary is a read of its own (GET /api/tickets/:id).
api.post('/api/tickets/:id/claim', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      branch: z.string().max(200).optional(),
      as: AgentName.optional(),
      // Each repo's branch; one of the project the ticket does not span yet is added to it.
      repos: z
        .array(z.object({ repoId: z.number().int(), branch: z.string().max(200) }))
        .max(20)
        .optional(),
    }),
  )
  return json(features.claimTicket(id(params), actor, { ...body, agent: isAgent(request) }))
})
api.get('/api/tickets/:id/git', async ({ params, url }) =>
  json(await needs.ticketGitView(id(params), { includes: url.searchParams.get('includes') === '1' })),
)
// Whether the branch of every ticket in work is on origin, one batch of git per repo; refresh fetches now.
api.get('/api/projects/:id/push', ({ params }) =>
  scoped(params.id!, projectPush, (scope) => combinedPush(pickProjects(scope))),
)
api.post('/api/projects/:id/push/refresh', async ({ params }) => json(await refreshProjectPush(id(params))))
// Closed tickets that still have workspaces, branches or worktrees; `reach=0` skips the merge checks.
api.get('/api/projects/:id/cleanup', ({ params, url }) => {
  const reach = url.searchParams.get('reach') !== '0'
  return scoped(
    params.id!,
    (projectId) => cleanupReport(projectId, { reach }),
    (scope) => combinedCleanup(pickProjects(scope, 'nav.cleanup'), { reach }),
  )
})
// Deletes closed tickets' worked branches, here or on origin, or with their worktrees: the human's,
// once confirmed on the Cleanup page, and an agent's (also MCP `cleanup_delete`) for local branches
// alone: a request of theirs with a worktree or an origin branch in it gets 403 whole. Each item is
// checked again first. Answers the job the work runs under at once (202): it reports each item as it
// lands and ends with the items' outcomes as its result; `GET /api/projects/:id/jobs` follows it.
api.post('/api/projects/:id/cleanup/delete', async ({ request, params, actor }) => {
  const body = await readJson(request, z.object({ items: DeleteItems }))
  const { job } = startCleanupDelete(id(params), body.items, actor, { agent: isAgent(request) })
  return json(job, 202)
})

// --- jobs: long operations reporting their progress, for the top bar to poll (jobs.ts) ---
// The project's jobs the caller may see, newest first: the human every one of them, an agent only its
// own there, so nothing leaks across projects or actors. Reads only, and no body.
api.get('/api/projects/:id/jobs', ({ request, params, actor }) => {
  const agent = isAgent(request) ? actor : null
  return scoped(
    params.id!,
    (projectId) => {
      projects.getProject(projectId)
      return jobs.listJobs(projectId, { agent })
    },
    (scope) => {
      const picked = pickProjects(scope)
      const ids = picked.projects.map((p) => p.id)
      return { items: jobs.listJobsOf(ids, { agent }), ...picked, errors: [] }
    },
  )
})
// Dismiss one job for every caller: the human any it can see, an agent only its own; a job of another
// project, another actor's or an unknown id is a 404. Dismissing a running one hides it, not the work.
api.delete('/api/jobs/:id', ({ request, params, actor }) => {
  const gone = jobs.dismissJob(id(params), { agent: isAgent(request) ? actor : null })
  if (!gone) throw notFound('job')
  return json({ ok: true })
})
// Test mode only, for the browser tests to watch a real job: starts one that ticks on a timer and
// ends succeeded (or with `fail`, failed). Anywhere but a test-mode board this is a 404.
const TestJob = z.object({
  projectId: z.number().int(),
  steps: z.number().int().min(1).max(100).default(6),
  ms: z.number().int().min(0).max(60_000).default(500),
  fail: z.boolean().default(false),
  reason: z.string().max(500).optional(),
})
let testJobCount = 0
api.post('/api/test/jobs', async ({ request, actor }) => {
  if (!testOnlyAllowed(authMode().boardEnv)) throw notFound('endpoint')
  const body = await readJson(request, TestJob)
  projects.getProject(body.projectId)
  const job = jobs.startJob({
    kind: 'test',
    // The e2e reads this from the answer, so its card and its toast are found by the same words.
    title: `Test job ${++testJobCount}`,
    projectId: body.projectId,
    actor,
    total: body.steps,
    href: `/projects/${body.projectId}/cleanup`,
  })
  let done = 0
  let timer: ReturnType<typeof setTimeout>
  const tick = () => {
    done += 1
    if (done >= body.steps) {
      if (body.fail) jobs.fail(job.id, body.reason ?? 'The test job was asked to fail')
      else jobs.succeed(job.id, { result: { summary: `Finished ${body.steps} steps` } })
      return
    }
    // Dismissed meanwhile: the timer has nothing left to move.
    if (!jobs.progress(job.id, { done, step: `Step ${done} of ${body.steps}` })) return
    timer = setTimeout(tick, body.ms)
    timer.unref()
  }
  timer = setTimeout(tick, body.ms)
  timer.unref()
  return json(job, 202)
})

// --- agent cards: tracked requests and important notices an agent opens for the human (agentCards.ts) ---
// The project's cards the caller may see, newest first: the human every one, an agent only its own and
// its sub-identities'. Not the board's in-memory jobs (above); the top bar merges both.
api.get('/api/projects/:id/agent-cards', ({ request, params, actor }) =>
  json(agentCards.listCards(id(params), { agent: isAgent(request) ? actor : null })),
)
// Opens a tracked card: the human's request (request) is the guard, and an agent opens it only. 403 for
// the human, 400 without the request.
api.post('/api/projects/:id/agent-cards', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      title: z.string().max(200).optional(),
      request: z.string().max(500).optional(),
      total: z.number().int().min(0).max(1_000_000).optional(),
      href: z.string().max(2_000).optional(),
    }),
  )
  return json(agentCards.startTracked({ name: actor, agent: isAgent(request) }, id(params), body), 201)
})
// Posts one notice: its reason it cannot wait is the guard.
api.post('/api/projects/:id/agent-cards/notices', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      title: z.string().max(200).optional(),
      body: z.string().max(2_000).optional(),
      reason: z.string().max(500).optional(),
      href: z.string().max(2_000).optional(),
    }),
  )
  return json(agentCards.postNotice({ name: actor, agent: isAgent(request) }, id(params), body), 201)
})
// Moves a running tracked card; 404 for another agent's or another project's, 409 once it ended.
api.post('/api/projects/:id/agent-cards/:cardId/progress', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ done: z.number().int().optional(), step: z.string().max(500).nullable().optional() }),
  )
  return json(
    agentCards.progressTracked(
      { name: actor, agent: isAgent(request) },
      id(params),
      id(params, 'cardId'),
      body,
    ),
  )
})
// Ends a running tracked card succeeded with a result or failed with a reason.
api.post('/api/projects/:id/agent-cards/:cardId/finish', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      state: z.enum(['succeeded', 'failed']),
      result: z.string().max(500).optional(),
      reason: z.string().max(500).optional(),
    }),
  )
  return json(
    agentCards.finishTracked(
      { name: actor, agent: isAgent(request) },
      id(params),
      id(params, 'cardId'),
      body,
    ),
  )
})
// Dismisses a card for everybody; the human only (an agent gets 403).
api.delete('/api/projects/:id/agent-cards/:cardId', ({ request, params, actor }) => {
  agentCards.dismissCard({ name: actor, agent: isAgent(request) }, id(params), id(params, 'cardId'))
  return json({ ok: true })
})

// --- notifications: the one feed of jobs, agent cards and alerts, and what the human does with alerts (alerts/) ---
// The project's jobs, cards and active alerts as one list of the same item shape, newest first. An agent
// sees its own jobs and cards and no alerts. Reads only.
api.get('/api/projects/:id/notifications', ({ request, params, actor }) => {
  const caller = { agent: isAgent(request) ? actor : null }
  return scoped(
    params.id!,
    (projectId) => notificationFeed(projectId, caller),
    (scope) => combinedFeed(pickProjects(scope), caller),
  )
})
// Marks every alert on show in the project seen. Every route below this one is the human's: an agent gets 403.
api.post('/api/projects/:id/notifications/seen', ({ request, params }) =>
  json(alertActions.markProjectSeen({ agent: isAgent(request) }, id(params))),
)
api.post('/api/alerts/:id/seen', ({ request, params }) => {
  alertActions.markSeen({ agent: isAgent(request) }, id(params))
  return json({ ok: true })
})
api.post('/api/alerts/:id/dismiss', ({ request, params }) => {
  alertActions.dismissAlert({ agent: isAgent(request) }, id(params))
  return json({ ok: true })
})
api.post('/api/alerts/:id/snooze', async ({ request, params }) => {
  const body = await readJson(request, z.object({ ms: z.number().int().positive() }))
  return json(alertActions.snoozeAlert({ agent: isAgent(request) }, id(params), body.ms))
})
// Runs the handler behind a button of kind action.
api.post('/api/alerts/:id/actions/:buttonId', async ({ request, params }) =>
  json(await alertActions.runAlertAction({ agent: isAgent(request) }, id(params), params.buttonId!)),
)
// Every alert type with its group and whether the project muted it, and the switch to mute one.
api.get('/api/projects/:id/alert-types', ({ params }) => json(alertActions.alertTypesOf(id(params))))
api.put('/api/projects/:id/alert-mutes/:type', ({ request, params }) => {
  alertActions.muteType({ agent: isAgent(request) }, id(params), params.type!)
  return json({ ok: true })
})
api.delete('/api/projects/:id/alert-mutes/:type', ({ request, params }) => {
  alertActions.unmuteType({ agent: isAgent(request) }, id(params), params.type!)
  return json({ ok: true })
})
// Test mode only, for the browser tests: writes an alert row of a test type (registered on first use)
// without waiting for a check. Anywhere but a test-mode board this is a 404.
const TestAlert = z.object({
  projectId: z.number().int().nullable(),
  subject: z.string().max(100).default(''),
  severity: z.enum(['info', 'warning', 'problem']).default('warning'),
  title: z.string().min(1).max(200),
  body: z.string().max(2_000).default(''),
  seen: z.boolean().default(false),
  // A link marked primary, as a desktop release's Download is.
  download: z.boolean().default(false),
})
let removeTestAlertType: (() => void) | null = null
api.post('/api/test/alerts', async ({ request }) => {
  if (!testOnlyAllowed(authMode().boardEnv)) throw notFound('endpoint')
  const body = await readJson(request, TestAlert)
  if (body.projectId !== null) projects.getProject(body.projectId)
  removeTestAlertType ??= registerForTest({
    type: 'test-alert',
    module: null,
    idea: 0,
    group: 'work',
    label: 'Test alert',
    description: 'An alert the browser tests write by hand',
    scope: 'project',
    check: () => [],
    actions: {
      ack: () => ({ message: 'Acknowledged', resolve: true }),
      nope: () => ({ ok: false, message: 'It did not work' }),
    },
  })
  const at = new Date().toISOString()
  const row = db
    .insert(schema.alerts)
    .values({
      projectId: body.projectId,
      type: 'test-alert',
      subject: body.subject,
      severity: body.severity,
      title: body.title,
      body: body.body,
      data: JSON.stringify({ details: [] }),
      buttons: JSON.stringify([
        {
          id: 'open',
          label: 'Open',
          kind: 'link',
          href: body.projectId ? `/projects/${body.projectId}` : '/',
        },
        { id: 'copy', label: 'Copy command', kind: 'copy', text: 'echo test' },
        { id: 'ack', label: 'Acknowledge', kind: 'action', primary: true },
        { id: 'nope', label: 'Try and fail', kind: 'action' },
        ...(body.download
          ? [
              {
                id: 'download',
                label: 'Download',
                kind: 'link',
                href: 'https://example.test/download',
                primary: true,
              },
            ]
          : []),
      ]),
      createdAt: at,
      updatedAt: at,
      seenAt: body.seen ? at : null,
    })
    .returning()
    .get()
  return json(row, 201)
})

// Every preview of the project's tickets, running or not, running first, and the board-wide use of the
// preview limit; reads only.
api.get('/api/projects/:id/previews', ({ params }) =>
  scoped(params.id!, projectPreviewsPage, (scope) => combinedPreviews(pickProjects(scope, 'nav.previews'))),
)
// Stop all: the previews the board runs for the project, and the links it may stop (linkPreview.ts). Over
// several projects, those of the ones the Previews page of that scope shows.
api.post('/api/projects/:id/previews/stop', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human stops all the previews of a project')
  return scoped(
    params.id!,
    (projectId) => stopProjectLinksAndPreviews(projectId, actor),
    (scope) => stopLinksAndPreviewsOf(pickProjects(scope, 'nav.previews'), actor),
  )
})

// parentTaskId adds them as subtasks of that top-level task.
api.post('/api/tickets/:id/tasks', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ tasks: z.array(NewTask).min(1), parentTaskId: z.number().int().positive().optional() }),
  )
  return json(features.addTasks(id(params), body.tasks, actor, { parentTaskId: body.parentTaskId }), 201)
})
// Agents and the human alike: a tick, new text, or the blocked tag (blocked, blockedReason). Ticking
// clears the tag, tagging a done task reopens it, and both at once is a 400.
api.patch('/api/tasks/:id', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ done: z.boolean().optional(), text: TaskText.optional(), ...TaskBlocked }),
  )
  return json(features.updateTask(id(params), body, actor))
})
api.delete('/api/tasks/:id', ({ params, actor }) => {
  features.deleteTask(id(params), actor)
  return json({ ok: true })
})

api.post('/api/tickets/:id/workspaces', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      name: z.string().min(1).max(100),
      branch: z.string().max(200).optional(),
      path: z.string().max(500).optional(),
      agent: z.string().max(80).optional(),
      previewUrl: PreviewUrl.optional(),
      // The repo of the ticket its worktree is of; the ticket's primary when left out.
      repoId: z.number().int().optional(),
    }),
  )
  return json(features.addWorkspace(id(params), body, actor), 201)
})
// Set or clear (null, '') the link where the workspace's branch runs for the human to try.
api.patch('/api/workspaces/:id', async ({ request, params, actor }) => {
  const body = await readJson(request, z.object({ previewUrl: PreviewUrl }))
  return json(features.setWorkspacePreview(id(params), body.previewUrl, actor))
})
// Whether that preview answers right now: `{running, status?, checkedAt, url}`, localhost URLs only;
// `managed`, the preview the board runs from the workspace; `cannotStart`, why it would not start one.
api.get('/api/workspaces/:id/preview', async ({ params }) =>
  json(await features.workspacePreview(id(params))),
)
// The board builds and runs the workspace's worktree as a preview (in the background; poll the GET).
api.post('/api/workspaces/:id/preview/start', ({ params, actor }) =>
  json(startPreview(id(params), actor), 202),
)
api.post('/api/workspaces/:id/preview/stop', async ({ params, actor }) => {
  if (!isActive(managedPreview(id(params))))
    throw new HttpError(409, 'the board runs no preview of this workspace')
  return json(await stopPreview(id(params), `stopped by ${actor}`, actor))
})
// The server an agent started behind the workspace's link, when the board can tell it runs from the
// workspace's worktree (linkPreview.ts). The board did not start it: the human's call only.
api.post('/api/workspaces/:id/preview/stop-link', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human stops a preview the board did not start')
  return json(await stopLinkPreview(id(params), actor))
})
api.post('/api/workspaces/:id/preview/restart', async ({ params, actor }) =>
  json(await restartPreview(id(params), actor), 202),
)
// A link to the workspace's running preview through the board's origin (previewProxy.ts): `{url, runId,
// expiresAt}`, valid for five minutes for anyone who holds it (send it only to the person meant to open it), for a browser that cannot send the agent token's header. The human's
// session, or an agent token of the preview's project.
api.post('/api/workspaces/:id/preview/link', ({ request, params }) => json(linkFor(request, id(params))))
// A branch the board has no worktree of (pushed from another machine): fetched from origin into a
// detached worktree of the board's own beside the checkout, registered and previewed (branchPreview.ts).
api.post('/api/tickets/:id/branch-preview', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({ branch: z.string().max(255).optional(), repoId: z.number().int().optional() }),
  )
  return json(await previewBranch(id(params), body, actor), 202)
})
// ?name=build (install and build) or server.
api.get('/api/workspaces/:id/preview/log', ({ params, url }) => {
  const name = z.enum(['build', 'server']).catch('build').parse(url.searchParams.get('name'))
  return new Response(previewLog(id(params), name), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
})
// The board continues a ticket's work by running the project's resume command (resume.ts): what happened
// the last times, and the Resume / Retry button, which is the human's alone.
// Wait for the human's answer on a decision card (the MCP tool wait_for_answer): the answer at once when
// the card is answered, else when it lands, else {answered: false, timedOut: true} after timeoutSeconds.
api.get('/api/tickets/:id/answer', async ({ request, params, url, actor }) => {
  const post = url.searchParams.get('postId')
  const seconds = url.searchParams.get('timeoutSeconds')
  return json(
    await waitAndReport({
      ticketId: id(params),
      postId: post === null ? undefined : intParam(post, 'postId'),
      timeoutSeconds:
        seconds === null
          ? undefined
          : query(z.coerce.number().int().min(1).max(WAIT_MAX_SECONDS), seconds, 'timeoutSeconds'),
      signal: request.signal,
      actor,
    }),
  )
})
api.get('/api/tickets/:id/resume', ({ params }) => json(ticketResume(id(params))))
api.post('/api/tickets/:id/resume', ({ request, params }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human resumes a ticket')
  return json(retryResume(id(params)), 202)
})
// Which agent CLIs the resume presets name are on this machine's PATH.
api.get('/api/resume/tools', () => json(presetTools()))
// The resume templates an agent or the human may pick (PUT /api/projects/:id/resume-template), and whether each
// one's program is on this machine's PATH.
api.get('/api/resume/templates', () => json(templateTools()))
// Picks the project's resume template, or turns it off (`template: null`). Agents may do it with their token:
// a template is fixed code, and only free text stays the human's (PATCH /api/projects/:id refuses it to them).
api.put('/api/projects/:id/resume-template', async ({ request, params, actor }) => {
  const body = await readJson(request, ResumeTemplateBody)
  return json(projects.seenBy(projects.setResumeTemplate(id(params), body.template, actor), isAgent(request)))
})
// Every run of every repo of the ticket, each with the workspace it runs from, its state and why it
// would not start; Start all and Stop all (repoId: one repo's only) answer each run's outcome.
api.get('/api/tickets/:id/runs', ({ params }) => json(ticketRuns.ticketRuns(id(params))))
const RunsScope = z.object({ repoId: z.number().int().optional() })
api.post('/api/tickets/:id/runs/start', async ({ request, params, actor }) =>
  json(ticketRuns.startTicketRuns(id(params), actor, await optionalJson(request, RunsScope))),
)
api.post('/api/tickets/:id/runs/stop', async ({ request, params, actor }) =>
  json(await ticketRuns.stopTicketRuns(id(params), actor, await optionalJson(request, RunsScope))),
)
// One run from one workspace: its state (building, running with its link, stopped, failed). A window
// showing a run asks about that run, not the workspace's first preview one.
api.get('/api/workspaces/:id/runs/:runId', ({ params }) => {
  const state = runState(id(params), id(params, 'runId'))
  if (!state) throw new HttpError(404, 'the board never ran that run of this workspace')
  return json(state)
})
// One run from one workspace. Nothing in the body is read: what runs is the stored config.
api.post('/api/workspaces/:id/runs/:runId/start', ({ params, actor }) =>
  json(startRun(id(params), id(params, 'runId'), actor), 202),
)
api.post('/api/workspaces/:id/runs/:runId/stop', async ({ params, actor }) => {
  if (!runActive(runState(id(params), id(params, 'runId'))))
    throw new HttpError(409, 'that run does not run from this workspace')
  return json(await stopRun(id(params), id(params, 'runId'), `stopped by ${actor}`, actor))
})
api.post('/api/workspaces/:id/runs/:runId/restart', async ({ params, actor }) =>
  json(await restartRun(id(params), id(params, 'runId'), actor), 202),
)
// ?name=build (install and build) or server (the start command's output).
api.get('/api/workspaces/:id/runs/:runId/log', ({ params, url }) => {
  const name = z.enum(['build', 'server']).catch('build').parse(url.searchParams.get('name'))
  return new Response(runLog(id(params), id(params, 'runId'), name), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
})
api.delete('/api/workspaces/:id', ({ params, actor }) => {
  features.deleteWorkspace(id(params), actor)
  return json({ ok: true })
})

// A post on the ticket; `progress` (default true, as agents post) marks a step of the work; `tab`
// (main or agents) says which tab of the feed it goes to, else the board picks it.
api.post('/api/tickets/:id/updates', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      body: z.string().min(1).max(50_000),
      attachmentIds: z.array(z.number().int()).default([]),
      as: AgentName.optional(),
      progress: z.boolean().default(true),
      tab: Tab.optional(),
    }),
  )
  if (body.as) agentOnly(request)
  const post = features.postUpdate(id(params), body.body, body.attachmentIds, actor, {
    as: body.as,
    progress: body.progress,
    tab: body.tab,
  })
  if (!isAgent(request)) stageHistory.reasonFromComment(post.ticketId, body.body, actor)
  return json(post, 201)
})
// The ticket's summary, at the top of the feed's main tab: each write is a new version (change: what
// changed, one line, from the second on); GET has every version, newest first. `as` is agents only.
api.put('/api/tickets/:id/summary', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      body: z.string().min(1).max(50_000),
      change: z.string().max(features.MAX_SUMMARY_CHANGE).optional(),
      attachmentIds: z.array(z.number().int()).default([]),
      as: AgentName.optional(),
    }),
  )
  if (body.as) agentOnly(request)
  return json(features.setSummary(id(params), body, actor))
})
api.get('/api/tickets/:id/summary', async ({ request, params }) =>
  json(
    await forAgent(request, {
      summary: features.getTicketFull(id(params)).summary,
      versions: features.summaryHistory(id(params)),
    }),
  ),
)
// A decision for the human: the question (body) and 2 to 5 options; blocks the ticket unless block: false.
api.post('/api/tickets/:id/decisions', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      body: z.string().min(1).max(50_000),
      options: z
        .array(
          z.object({
            label: z.string().min(1).max(200),
            detail: z.string().max(2_000).optional(),
            recommended: z.boolean().optional(),
          }),
        )
        .min(2)
        .max(5),
      as: AgentName.optional(),
      block: z.boolean().default(true),
      tab: Tab.optional(),
    }),
  )
  if (body.as) agentOnly(request)
  return json(features.askDecision(id(params), body, actor), 201)
})
// Only the human decides; agents read the answer.
api.put('/api/updates/:id/decision', async ({ request, params, actor }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human decides')
  const body = await readJson(
    request,
    z.object({ option: z.number().int().min(0), note: z.string().max(5_000).default('') }),
  )
  const origin = await features.answerOrigin(id(params), body.option)
  return json(features.decide(id(params), body.option, body.note, actor, { origin }))
})
// The orchestrator's record of the human's answer given in the chat: only a connected agent, never as
// one of the project's agents nor as a sub-identity (features.relayDecision checks these, and that the
// card is open).
api.post('/api/updates/:id/decision/relay', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      option: z.number().int().min(0),
      words: z.string().trim().min(1).max(5_000),
      as: AgentName.optional(),
    }),
  )
  const origin = await features.answerOrigin(id(params), body.option)
  return json(
    features.relayDecision(id(params), body, actor, {
      agent: isAgent(request),
      delegated: callerInfo(request).parent !== '',
      origin,
    }),
  )
})
// Its author edits or deletes a post or reply; the human (passkey) any.
api.patch('/api/updates/:id', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      body: z.string().min(1).max(50_000).optional(),
      progress: z.boolean().optional(),
      // Moves the post to that tab of the ticket's feed.
      tab: Tab.optional(),
    }),
  )
  return json(features.editPost(id(params), body, actor, { human: !isAgent(request) }))
})
api.delete('/api/updates/:id', async ({ request, params, actor }) => {
  await features.deletePost(id(params), actor, { human: !isAgent(request) })
  return json({ ok: true })
})

// --- comments ---
api.get('/api/comments', async ({ request, url }) => {
  const parentType = query(z.enum(COMMENT_PARENTS), url.searchParams.get('parentType'), 'parentType')
  const parentId = intParam(url.searchParams.get('parentId') ?? '', 'parentId')
  return json(await forAgent(request, features.listComments(parentType, parentId)))
})
// Threads in a project where someone spoke after the caller, on things the caller owns or spoke in;
// ?since=<cursor> keeps only the ones with something new. /inbox is the same without bodies.
api.get('/api/projects/:id/threads', ({ params, url, actor }) =>
  json(features.myThreads(id(params), actor, url.searchParams.get('since'))),
)
api.get('/api/projects/:id/inbox', ({ params, url, actor }) =>
  json(features.checkInbox(id(params), actor, url.searchParams.get('since'))),
)
// The human's comments no agent has addressed yet, oldest first (the MCP's latest_actions).
api.get('/api/projects/:id/latest-actions', async ({ params, request }) =>
  json(await forAgent(request, unanswered.unansweredHumanComments(id(params)))),
)
api.post('/api/comments', async ({ request, actor }) => {
  const body = await readJson(
    request,
    z.object({
      parentType: z.enum(COMMENT_PARENTS),
      parentId: z.number().int(),
      replyTo: z.number().int().nullable().optional(),
      body: z.string().min(1).max(20_000),
      attachmentIds: z.array(z.number().int()).optional(),
      as: AgentName.optional(),
      // On a ticket without replyTo: the tab of its feed the post goes to.
      tab: Tab.optional(),
    }),
  )
  if (body.as) agentOnly(request)
  const comment = features.addComment(body, actor)
  // The human's word on a ticket can name the reason of its latest send-back.
  if (!isAgent(request)) {
    const ticketId =
      body.parentType === 'ticket'
        ? body.parentId
        : body.parentType === 'update'
          ? features.getPost(body.parentId).ticketId
          : null
    if (ticketId !== null) stageHistory.reasonFromComment(ticketId, body.body, actor)
  }
  return json(comment, 201)
})
api.patch('/api/comments/:id', async ({ request, params, actor }) => {
  const body = await readJson(request, z.object({ body: z.string().min(1).max(20_000) }))
  return json(features.editComment(id(params), body.body, actor, { human: !isAgent(request) }))
})
api.delete('/api/comments/:id', async ({ request, params, actor }) => {
  await features.deleteComment(id(params), actor, { human: !isAgent(request) })
  return json({ ok: true })
})

// --- uploads ---
api.post('/api/uploads', async ({ request, actor }) => {
  const type = request.headers.get('content-type') ?? ''
  if (type.startsWith('multipart/form-data')) {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) throw new HttpError(400, 'multipart field "file" is required')
    // Beside the file: what the canvas drew on it, as JSON. Absent for a file that was not drawn on.
    const annotations = form.get('annotations')
    if (annotations !== null && typeof annotations !== 'string')
      throw new HttpError(400, 'multipart field "annotations" must be JSON text')
    let document: unknown
    if (typeof annotations === 'string') {
      try {
        document = JSON.parse(annotations)
      } catch {
        throw new HttpError(400, 'multipart field "annotations" is not JSON')
      }
    }
    const a = await uploads.saveUpload(file, actor, document)
    return json({ ...a, url: uploads.attachmentUrl(a) }, 201)
  }
  const body = await readJson(
    request,
    z.union([
      z.object({ path: z.string().min(1) }),
      z.object({ name: z.string().min(1), base64: z.string().min(1), mime: z.string().optional() }),
    ]),
  )
  const a =
    'path' in body
      ? await uploads.saveFromPath(body.path, actor)
      : await uploads.saveBase64(body.name, body.base64, actor, body.mime)
  return json({ ...a, url: uploads.attachmentUrl(a) }, 201)
})
// Uploads nothing points at, older than a day (the board also does this hourly); the human's call.
api.delete('/api/uploads/unattached', async ({ request }) => {
  if (isAgent(request)) throw new HttpError(403, 'only the human deletes unattached uploads')
  return json(await deleteUnattachedUploads())
})
// For agents: the file's local path is there to open (fetched into the cache first with STORAGE=s3).
api.get('/api/uploads/:id/info', async ({ params }) =>
  json(await uploads.ensureLocalFiles(uploads.attachmentView(uploads.getAttachment(id(params))))),
)
// The bytes, whole or the one range asked for (videos seek with Range). A page or markup (HTML, SVG, XML) runs
// script in the browser, on this origin with the viewer's session, so only the types in uploads.serveAs are shown.
// ?size=small|screen: a smaller copy of a picture (pictures.ts), or the file itself where there is none to make.
api.get('/api/uploads/:id', async ({ request, params, url }) => {
  const a = uploads.getAttachment(id(params))
  const size = url.searchParams.get('size')
  if (size !== null && !isPictureSize(size)) throw new HttpError(400, 'size is small or screen')
  const copy = size ? await pictureCopy(a, size) : null
  if (copy?.kind === 'copy')
    return new Response(Readable.toWeb(fs.createReadStream(copy.file)) as ReadableStream, {
      headers: {
        'content-type': 'image/webp',
        'content-length': String(copy.bytes),
        'cache-control': KEPT,
        'content-disposition': `inline; filename="${encodeURIComponent(`${a.name}.webp`)}"`,
        'x-content-type-options': 'nosniff',
      },
    })
  const range = parseRange(request.headers.get('range'), a.size)
  const stream = await fileStore.read(a.storedAs, range ?? undefined)
  const served = uploads.serveAs(a.mime)
  const headers: Record<string, string> = {
    'content-type': served.type,
    'accept-ranges': 'bytes',
    // A copy that was not ready is asked for again next time.
    'cache-control': copy?.kind === 'not-ready' ? 'no-store' : KEPT,
    'content-disposition': `${served.inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(a.name)}"`,
    'x-content-type-options': 'nosniff',
  }
  const body = Readable.toWeb(stream) as ReadableStream
  if (!range) return new Response(body, { headers: { ...headers, 'content-length': String(a.size) } })
  return new Response(body, {
    status: 206,
    headers: {
      ...headers,
      'content-length': String(range.end - range.start + 1),
      'content-range': `bytes ${range.start}-${range.end}/${a.size}`,
    },
  })
})

// The project's gallery: the files on its tickets, newest first by default, a page at a time. ?type=image,pdf (kinds,
// comma-separated), ?from=&to= (local days, inclusive), ?sort= (an order of GALLERY_SORTS), ?archived=include, ?cursor= (the
// last page's next), ?limit= (60 by default, 200 at most).
// The roadmap: the top-level tickets being worked, blocked or in review, each with its tasks and its
// lanes' (not cancelled), read-only.
api.get('/api/projects/:id/roadmap', ({ params }) =>
  scoped(params.id!, roadmap, (scope) => combinedRoadmap(pickProjects(scope, 'nav.roadmap'))),
)

// --- the work timeline (workTimeline.ts): agents' spans, hand-offs, waits and heartbeats, the board's own events ---
// One agent event on a ticket of this project, by kind (span_start, span_end, handoff, wait_start, wait_end,
// heartbeat); the board's kinds are its own. A ticket of another project is a 403.
api.post('/api/projects/:id/tickets/:ticketId/events', async ({ request, params, actor }) => {
  const body = await readJson(request, work.EventBody)
  return json(work.recordEvent(id(params), id(params, 'ticketId'), body, actor), 201)
})
// Every event of a ticket, newest first, and its timeline: spans, waits, hand-offs, marks, totals, stalled.
api.get('/api/tickets/:id/events', ({ params }) => json(work.ticketTimeline(id(params))))
// The project's working / waiting / blocked-on-human totals and each ticket's, with its stalled flag.
api.get('/api/projects/:id/work', ({ params }) => json(work.projectWork(id(params))))

api.get('/api/projects/:id/gallery', async ({ request, params, url }) => {
  const q = url.searchParams
  const limit = q.get('limit')
  const filters = query(
    GalleryQuery,
    {
      type: q.get('type')?.split(',').filter(Boolean),
      from: q.get('from') || undefined,
      to: q.get('to') || undefined,
      sort: q.get('sort') || undefined,
      archived: q.get('archived') || undefined,
      cursor: q.get('cursor') || undefined,
      limit: limit ? Number(limit) : undefined,
    },
    'query',
  )
  return scoped(
    params.id!,
    (projectId) => forAgent(request, listGallery(projectId, filters)),
    (scope) => forAgent(request, combinedGallery(pickProjects(scope, 'nav.gallery'), filters)),
  )
})

// --- reviews ---
// ?pr=&sha=&repoId= narrow the results; the summaries are left out (GET /api/reviews/results/:id has one).
api.get('/api/projects/:id/reviews/results', ({ params, url }) => {
  const q = url.searchParams
  const num = (k: string) => (q.get(k) ? intParam(q.get(k)!, k) : undefined)
  const rows = reviews.listResults(id(params), num('limit') ?? 20, {
    prNumber: num('pr'),
    sha: q.get('sha') || undefined,
    repoId: num('repoId'),
  })
  return json(rows.map(({ summaryMd: _summary, ...r }) => r))
})
api.get('/api/projects/:id/reviews', ({ params }) => json({ results: reviews.listResults(id(params)) }))
api.post('/api/projects/:id/reviews/results', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      prNumber: z.number().int().positive(),
      sha: z.string().min(7).max(64),
      verdict: z.string().min(1).max(100),
      summaryMd: z.string().max(100_000),
      checks: z.record(z.string(), z.string()).optional(),
      counts: z.record(z.string(), z.number()).optional(),
      repoId: z.number().int().optional(),
      round: z.number().int().min(1).optional(),
      findings: z.array(z.record(z.string(), z.unknown())).optional(),
    }),
  )
  return json(reviews.postResult(id(params), body, actor), 201)
})
api.get('/api/reviews/results/:id', ({ params }) => json(reviews.getResult(id(params))))
api.patch('/api/projects/:id/reviews/results/:resultId/findings/:findingId', async ({ request, params }) => {
  const body = await readJson(request, z.object({ fixedIn: z.string().max(64).nullable() }))
  return json(reviews.setFindingFixed(id(params), id(params, 'resultId'), params.findingId!, body.fixedIn))
})

// --- run reports: how each subagent run went, written before it hands back (runReports.ts) ---
// ?agent=&ticketId=&round=&limit= narrow the project's list (newest first, each with its ticket's title).
api.get('/api/projects/:id/run-reports', ({ params, url }) => {
  const q = url.searchParams
  const num = (k: string) => (q.get(k) ? intParam(q.get(k)!, k) : undefined)
  return json(
    runReports.listReports(id(params), Math.min(num('limit') ?? 60, 200), {
      agent: q.get('agent') || undefined,
      ticketId: num('ticketId'),
      round: num('round'),
    }),
  )
})
api.post('/api/projects/:id/run-reports', async ({ request, params, actor }) => {
  const body = await readJson(request, runReports.RunReportBody)
  return json(runReports.writeReport(id(params), body, actor), 201)
})
// One report in full, scoped to its project: another project's is a 404.
api.get('/api/projects/:id/run-reports/:reportId', ({ params }) =>
  json(runReports.getReport(id(params), id(params, 'reportId'))),
)
// The common part every template carries: what a new project agent's report template starts as.
api.get('/api/run-reports/template', () => json({ template: projectAgents.commonRunReportTemplate }))

// --- summary: what waits on the human, in progress, done today, next, carrying over ---
// ?projectId= for one project or several (3,7); every project otherwise, one block each. `actor` names who asked, for the
// Needs you entries this browser remembers as opened for them (per actor, src/lib/needsYou.ts).
api.get('/api/summary', async ({ url, actor }) => {
  const opts = { refreshPrs: true }
  return scoped(
    url.searchParams.get('projectId') || ALL_SCOPE,
    async (projectId) => ({ ...(await getSummaryInTurns(projectId, opts)), actor }),
    async (scope) => ({ ...(await combinedSummary(pickProjects(scope), opts)), actor }),
    'projectId',
  )
})

// What is happening on one project right now, for a session that is starting: live now, recently
// active, what waits on the human, what is in review, the last posts, and the clock it measured
// against. `?windowMinutes=` widens or narrows the live window (the project's stallMinutes by default).
api.get('/api/projects/:id/live-work', ({ params, url }) => {
  const window = url.searchParams.get('windowMinutes')
  const opts = { windowMinutes: window ? intParam(window, 'windowMinutes') : undefined }
  return scoped(
    params.id!,
    (projectId) => getLiveWork(projectId, opts),
    (scope) => combinedLiveWork(pickProjects(scope), opts),
  )
})

// --- daily ---
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
/** A query parameter that must match `schema`: a 400 naming it otherwise. */
const query = <T extends z.ZodType>(schema: T, value: unknown, name: string): z.infer<T> => {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new HttpError(400, `${name}: ${z.prettifyError(parsed.error)}`)
  return parsed.data
}
api.get('/api/daily', ({ url }) => {
  const date = query(Day, url.searchParams.get('date') ?? today(), 'date')
  const project = url.searchParams.get('projectId')
  // Without one, everything that day, the board's own lines and those of projects since deleted included.
  if (!project) return json(dailyReport(date))
  return scoped(
    project,
    (projectId) => dailyReport(date, projectId),
    (scope) => combinedDaily(date, pickProjects(scope, 'nav.daily')),
    'projectId',
  )
})

// --- reports: how a project's reports are made and when they are due, and the reports per period ---
api.get('/api/projects/:id/report-settings', ({ params }) => json(reports.getReportSettings(id(params))))
// Agents may change them too; a change of the prompt or template by an agent waits on the human.
api.patch('/api/projects/:id/report-settings', async ({ request, params, actor }) => {
  const { promptWas, templateWas, ...change } = await readJson(
    request,
    // The texts the page showed as it sent new ones: refused when they are others by now.
    reports.ReportSettingsPatch.extend({ promptWas: z.string(), templateWas: z.string() }).partial(),
  )
  const now = reports.getReportSettings(id(params))
  if (change.prompt !== undefined) refuseUnseen(promptWas, now.prompt, "the prompt's words")
  if (change.template !== undefined) refuseUnseen(templateWas, now.template, "the template's words")
  return json(reports.setReportSettings(id(params), change, actor, { agent: isAgent(request) }))
})
// Every change of the prompt or the template, newest first; ?field=prompt|template keeps one.
api.get('/api/projects/:id/report-settings/changes', async ({ params, url }) => {
  const field = url.searchParams.get('field')
  return json(
    await settingsHistory.listChanges(id(params), {
      field: field ? query(z.enum(['prompt', 'template']), field, 'field') : undefined,
    }),
  )
})
api.get('/api/report-settings/changes/:id', async ({ params }) =>
  json(await settingsHistory.getChange(id(params))),
)
// Only the human settles an agent's change: keep it, or put the field back as it was before it.
const humanSettles = (request: Request) => {
  if (isAgent(request))
    throw new HttpError(403, "only the human accepts or reverts a change of the report's prompt or template")
}
api.post('/api/report-settings/changes/:id/accept', async ({ request, params, actor }) => {
  humanSettles(request)
  return json(await settingsHistory.acceptChange(id(params), actor))
})
api.post('/api/report-settings/changes/:id/revert', async ({ request, params, actor }) => {
  humanSettles(request)
  return json(await settingsHistory.revertChange(id(params), actor))
})
// ?from=&to= (YYYY-MM-DD): the periods in between, newest first, each with its status and latest report.
api.get('/api/projects/:id/reports', async ({ request, params, url }) =>
  json(
    await forAgent(
      request,
      reports.listReports(id(params), {
        from: url.searchParams.get('from') || undefined,
        to: url.searchParams.get('to') || undefined,
      }),
    ),
  ),
)
// period defaults to the current one; attachmentIds are uploads (POST /api/uploads) to attach.
api.post('/api/projects/:id/reports', async ({ request, params, actor }) => {
  const body = await readJson(
    request,
    z.object({
      period: Day.optional(),
      body: z.string().max(100_000).optional(),
      attachmentIds: z.array(z.number().int()).default([]),
    }),
  )
  return json(await reports.postReport(id(params), body, actor), 201)
})
// claude writes the period's report (the current one without period) from the prompt, the template and
// the period's activity, stored as a new version; 409 while one is being written for the project.
api.post('/api/projects/:id/reports/generate', async ({ request, params }) => {
  const GenerateBody = z.object({ period: Day.optional() })
  const body = (await request.clone().text()).trim() ? await readJson(request, GenerateBody) : {}
  return json(await generateReport(id(params), body), 201)
})
// Every version posted for a period, newest first.
api.get('/api/projects/:id/reports/:period', async ({ request, params }) =>
  json(await forAgent(request, reports.reportVersions(id(params), params.period!))),
)
// Every project's report for the period holding ?date= (today by default), for the all-projects Daily page.
api.get('/api/reports/overview', async ({ request, url }) =>
  json(
    await forAgent(
      request,
      await reportsOverview(query(Day, url.searchParams.get('date') ?? today(), 'date')),
    ),
  ),
)
// The projects whose report the board is reminding about right now (due soon, or missing).
api.get('/api/report-due', async () => json({ items: await reportsDue() }))
// What reached origin today on the project's repos: commits and lines, by repo and branch.
api.get('/api/projects/:id/pushed-today', async ({ params }) => json(await pushedToday(id(params))))

// --- MCP ---
api.on('POST', '/api/mcp', ({ request, actor }) => handleMcp(request, actor))
api.on('GET', '/api/mcp', ({ request, actor }) => handleMcp(request, actor))
api.on('DELETE', '/api/mcp', ({ request, actor }) => handleMcp(request, actor))

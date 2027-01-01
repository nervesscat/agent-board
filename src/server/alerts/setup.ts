import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { and, desc, eq, isNull } from 'drizzle-orm'

import { db, schema } from '#/db'
import { DAY_MS } from '#/lib/alerts'
import { escapeMarkdown } from '#/lib/markdownPlain'
import { AGENT_CLIENTS, type AgentClient } from '#/lib/constants'
import { AGENTS, repoClaudeDir, reviewSkillsInstall, sessionSkillInstall, skillInstall } from '#/lib/agents'
import { hasGitSide } from '#/lib/kinds'
import type { UpdatesState } from '#/lib/updates'
import { addressFor, asBoardAddress } from '../boardAddress'
import * as agents from '../agents'
import type { SkillTransport } from '../agents'
import { checkHostTools, hostTools, type HostTool, type HostTools, type ToolName } from '../hostTools'
import { listStages, type Stage } from '../stages'
import { listAgentTokens } from '../tokens'
import { checkForUpdates, insideDesktopApp, installUpdate, releaseCheckOn, updatesState } from '../updates'
import { StateUnknown, type AlertCandidate, type AlertType } from './registry'
import { dayOf } from './times'

/**
 * The alerts about the board's own setup and versions (group `setup`): the skills it serves against the
 * copies installed on this machine, a newer release of the app, tickets waiting in the Release stage, the
 * agent tokens that run out, an update stuck in the desktop app, repos without the skills and the tools
 * the board runs. Each type is made by a function that takes the board's edges (the home folder, the
 * desktop app's updater, the host-tools check), so a test hands it fakes at the edges and nothing else.
 */

/** What a type reaches outside the database and the files it reads: swapped in tests. */
export interface SetupEdges {
  /** The home the board runs as: where the board and session skills are installed. */
  home: () => string
  /** The desktop app's updater, or the board's own release check outside it (`updates.ts`). */
  updates: {
    inside: () => boolean
    /** Whether anything on this board learns of new releases: the app's updater, or the check that is on. */
    checks: () => boolean
    state: () => Promise<UpdatesState>
    check: () => Promise<UpdatesState>
    install: () => Promise<UpdatesState>
  }
  /** The check of the tools on this machine (`hostTools.ts`). */
  tools: { last: () => HostTools | null; check: () => Promise<HostTools> }
}

export const realEdges: SetupEdges = {
  home: () => os.homedir(),
  updates: {
    inside: insideDesktopApp,
    checks: () => insideDesktopApp() || releaseCheckOn(),
    state: updatesState,
    check: checkForUpdates,
    install: installUpdate,
  },
  tools: { last: hostTools, check: checkHostTools },
}

const SETTINGS = '/settings#updates'
const AGENTS_PAGE = '/agents'
const lines = (items: string[], most = 8) =>
  items.length > most ? [...items.slice(0, most), `and ${items.length - most} more`] : items

// --- 1: skills outdated ---

const CLIENT_LABEL: Record<AgentClient, string> = {
  claude: AGENTS.claude.label,
  codex: AGENTS.codex.label,
  opencode: AGENTS.opencode.label,
}

/** A SKILL.md as installed on this machine, when there is one: its client and what it is. */
interface InstalledSkill {
  what: string
  file: string
  /** What the update writes in its place. */
  write: () => Promise<unknown>
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch {
    return null
  }
}

const lf = (text: string) => text.replace(/\r\n/g, '\n')

const MARKER = asBoardAddress('http://board-address.invalid')
// An origin without the punctuation that may follow it in a sentence.
const ORIGIN = /^https?:\/\/[^\s"'`)<>/]+?(?=[.,;:]?(?:[\s"'`)<>/]|$))/

/**
 * The board address `installed` records when it is the skill the board serves for `transport` in all
 * but that address (every place the address stands holds the same one), else null.
 */
function recordedUrl(client: AgentClient, transport: SkillTransport, installed: string): string | null {
  const text = lf(installed)
  const before = lf(agents.renderSkill(client, transport, MARKER)).split(MARKER)[0]!
  if (!text.startsWith(before)) return null
  const url = ORIGIN.exec(text.slice(before.length))?.[0]
  if (!url) return null
  return lf(agents.renderSkill(client, transport, asBoardAddress(url))) === text ? url : null
}

/** An address in a skill that no longer matches what is served: the first board-looking one, to keep. */
const looseAddress = (installed: string): string | null =>
  /https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/.exec(installed)?.[0] ?? null

/**
 * Whether `installed` names the board's own address `own` as a whole origin: the text after it must not go on
 * the host or the port. Without a port in `own`, a copy at any port of that host is another origin; with one, a
 * longer port is. A host whose name starts with `own`'s is another origin too. A full stop after it is fine.
 */
const namesOwn = (installed: string, own: string) =>
  installed
    .split(own)
    .slice(1)
    .some((after) => !/^(?:[\w-]|\.\w|:\d)/.test(after))

/** The address an outdated copy is rewritten at: the one it keeps when it names a board address, else the served one. */
const keptOrServed = (installed: string) => {
  const own = addressFor(false)
  const kept = looseAddress(installed) ?? (namesOwn(installed, own) ? own : null)
  return kept === null ? addressFor(true) : asBoardAddress(kept)
}

/**
 * The board and session skills installed under `home` that differ from what the board serves now. A
 * skill that is not installed is not outdated (idea 18 says when none is). A copy of the board skill
 * is current when it equals the MCP or the REST variant, fetched through any of the board's addresses.
 */
export async function outdatedAgentSkills(home: string): Promise<InstalledSkill[]> {
  // Every copy is read at once; the list keeps the order of the CLIs, and of the skills in each.
  const perClient = await Promise.all(
    AGENT_CLIENTS.map(async (client) => {
      const out: InstalledSkill[] = []
      const label = CLIENT_LABEL[client]
      const [board, session, goldenRules] = await Promise.all([
        readText(path.join(agents.skillDir(client, home), 'SKILL.md')),
        readText(agents.sessionSkillFile(client, home)),
        // The golden rules skill a CLI installed by its own line, as the session skill.
        readText(agents.goldenRulesSkillFile(client, home)),
      ])
      if (board !== null) {
        // A copy is current when it equals what the board serves, whatever address it records: a preview
        // board on this machine shares the home with the live one and serves it at another port.
        const current = agents.SKILL_TRANSPORTS.some((t) => recordedUrl(client, t, board) !== null)
        if (!current) {
          // A copy for a session without the MCP tools stays one.
          const transport = board.includes('REST API, no MCP tools)') ? 'rest' : 'mcp'
          out.push({
            what: `Board skill for ${label}`,
            file: path.join(agents.skillDir(client, home), 'SKILL.md'),
            // The address already in the file stays: only what really differs is rewritten.
            write: () => agents.installSkill(client, home, transport, keptOrServed(board)),
          })
        }
      }
      if (session !== null && lf(session) !== lf(agents.sessionSkill()))
        out.push({
          what: `Session skill for ${label}`,
          file: agents.sessionSkillFile(client, home),
          write: () => agents.installSessionSkill(client, home),
        })
      if (goldenRules !== null && lf(goldenRules) !== lf(agents.goldenRulesSkill()))
        out.push({
          what: `Golden rules skill for ${label}`,
          file: agents.goldenRulesSkillFile(client, home),
          write: () => agents.installGoldenRulesSkill(client, home),
        })
      return out
    }),
  )
  return perClient.flat()
}

const reviewFilesChanged = (files: { path: string; status: string }[]) =>
  files.filter((f) => f.status !== 'current').map((f) => `${f.path} (${f.status})`)

type GlobalReviewSkills = Awaited<ReturnType<typeof agents.reviewSkillsStatus>>['global']

/**
 * The outdated skills that are not files of the review skills installed in `review`'s folder.
 *
 * One rule says when a CLI's own skill is the review skills' own file: its folder is the folder of that
 * bundle file (the two folders compared through `fs.realpath`; a folder that is not there is compared as
 * its resolved path) and the two file names are equal. A link at the file itself is never followed: two
 * files in two folders are two installs, each named and each written. What the rule gives:
 *
 * - CLAUDE_HOME at this home's `.claude`: Claude Code's own golden rules file is the review skills' copy,
 *   one file, named once (as the review skills' file) and written once.
 * - A `~/.claude` that links to the folder CLAUDE_HOME names: the same folder, so one file again.
 * - CLAUDE_HOME elsewhere: two folders, two files, each named.
 * - A review skills' file that is a link to another CLI's copy: two folders, both named, both written.
 * - The review skills not installed, or their folder unreachable: every CLI's own copy is named by itself.
 */
async function besideReviewSkills(
  skills: InstalledSkill[],
  review: GlobalReviewSkills,
): Promise<InstalledSkill[]> {
  if (review.status === 'none' || review.status === 'unreachable') return skills
  const inFolder = async (file: string) => {
    const dir = path.resolve(path.dirname(file))
    return { dir: await fs.realpath(dir).catch(() => dir), name: path.basename(file) }
  }
  const bundle = await Promise.all(
    review.files.map((f) => inFolder(path.resolve(review.path, ...f.path.split('/')))),
  )
  const beside: InstalledSkill[] = []
  for (const s of skills) {
    const own = await inFolder(s.file)
    if (!bundle.some((b) => path.relative(b.dir, own.dir) === '' && b.name === own.name)) beside.push(s)
  }
  return beside
}

function skillsOutdatedType(edges: SetupEdges): AlertType {
  return {
    type: 'skills-outdated',
    // Board-wide: the skills on this machine, in no project's menu page.
    module: null,
    idea: 1,
    group: 'setup',
    label: 'Skills were updated',
    description:
      'The board, session or review skills installed on this machine differ from what the board serves.',
    scope: 'board',
    async check() {
      const [{ global: review }, outdated] = await Promise.all([
        agents.reviewSkillsStatus(),
        outdatedAgentSkills(edges.home()),
      ])
      const agentSkills = await besideReviewSkills(outdated, review)
      const reviewOutdated = review.status === 'outdated'
      if (!agentSkills.length && !reviewOutdated) return []
      const details = [
        ...agentSkills.map((s) => `${escapeMarkdown(s.what)}: ${escapeMarkdown(s.file)}`),
        ...(reviewOutdated
          ? reviewFilesChanged(review.files).map((f) => `Review skills: ${escapeMarkdown(f)}`)
          : []),
      ]
      return [
        {
          severity: 'warning',
          title: 'Skills were updated',
          body: 'Agents follow the copy on this machine until you update it.',
          details: lines(details, 12),
          buttons: [
            { id: 'update', label: 'Update', kind: 'action', primary: true },
            { id: 'open', label: 'Open the skills', kind: 'link', href: `${AGENTS_PAGE}#review-skills` },
          ],
        },
      ]
    },
    actions: {
      /** What the Install skill buttons do (api.ts), for the copies that are outdated. */
      async update() {
        const written: string[] = []
        const [{ global: review }, outdated] = await Promise.all([
          agents.reviewSkillsStatus(),
          outdatedAgentSkills(edges.home()),
        ])
        for (const s of await besideReviewSkills(outdated, review)) {
          await s.write()
          written.push(s.what)
        }
        if (review.status === 'outdated') {
          await agents.installReviewSkills()
          written.push('Review skills')
        }
        return {
          message: written.length ? `Updated: ${written.join(', ')}` : 'Already up to date',
          resolve: true,
        }
      },
    },
  }
}

function repoSkillsOutdatedType(): AlertType {
  return {
    type: 'repo-skills-outdated',
    module: 'nav.repositories',
    idea: 1,
    group: 'setup',
    label: 'Repo skills were updated',
    description: "The review skills in a repo's own .claude folder differ from what the board serves.",
    scope: 'project',
    async check(ctx) {
      if (ctx.projectId === null) return []
      const { repos } = await agents.reviewSkillsStatus(ctx.projectId)
      const found: AlertCandidate[] = []
      for (const repo of repos) {
        if (repo.status !== 'outdated') continue
        found.push({
          subject: String(repo.repoId),
          severity: 'warning',
          title: `Review skills in ${repo.repoName} were updated`,
          body: 'Agents in this repo follow the old copy until it is updated.',
          details: lines(reviewFilesChanged(repo.files).map(escapeMarkdown)),
          buttons: [
            {
              id: 'copy',
              label: 'Copy update command',
              kind: 'copy',
              text: reviewSkillsInstall('bash', agents.addressFor(true), '', repoClaudeDir(repo.repoPath)),
            },
            { id: 'open', label: 'Open the skills', kind: 'link', href: `${AGENTS_PAGE}#review-skills` },
          ],
        })
      }
      return found
    },
  }
}

// --- 2: a board update is available ---

/**
 * The newer release the board knows of, from the updater's state: null when there is none to tell of.
 * The release found stays known while a later check runs or fails (the state keeps it). With none known
 * yet and the answer still to come (not checked since a restart, checking, a check that failed), the
 * check cannot tell: StateUnknown keeps the alert as it is, its dismissal included, rather than resolving
 * it until the next answer raises it again as new.
 */
function knownRelease(state: UpdatesState): { version: string; date: string | null } | null {
  if (state.mode === 'desktop') {
    // An install under way (or one that needs a manual step, its own alert) was asked for: done here.
    if (['none', 'unsupported', 'downloading', 'installing', 'manual'].includes(state.status)) return null
    if (state.newest) return state.newest
    // With the automatic check off, nothing comes unless the human checks.
    if (state.status === 'idle' && !state.settings.autoCheck) return null
    throw new StateUnknown('the desktop app has not found out yet')
  }
  if (state.status === 'off' || state.status === 'none') return null
  if (state.newest) return state.newest
  throw new StateUnknown('the release check has not found out yet')
}

function boardUpdateType(edges: SetupEdges): AlertType {
  return {
    type: 'board-update-available',
    // Board-wide: a release of the board itself.
    module: null,
    idea: 2,
    group: 'setup',
    label: 'Board update available',
    description: 'A newer release of CrossBoard is out.',
    scope: 'board',
    applies: edges.updates.checks,
    /**
     * Raised for every newer release, whether or not this browser's update card skipped it (that memory
     * lives in the browser: `lib/updateCard.ts`): the alert is the place a release stays findable, in
     * every project's bell and every browser. The human's dismissal is of this release alone, for good;
     * the next one is a new alert. Resolved once the board runs that release (nothing newer is found).
     */
    stickyDismiss: true,
    async check() {
      const state = await edges.updates.state()
      const newest = knownRelease(state)
      if (!newest) return []
      const released = newest.date ? ` Released ${dayOf(newest.date)}.` : ''
      if (state.mode === 'desktop')
        return [
          {
            subject: newest.version,
            severity: 'info',
            title: `CrossBoard ${newest.version} is available`,
            body: `This board runs ${state.installed}.${released}`,
            // A copy that cannot install the release itself (unpacked, or in a folder it cannot write to)
            // offers the file to download, which the app's install would refuse.
            buttons: state.canInstall
              ? [
                  { id: 'install', label: 'Download and install', kind: 'action', primary: true },
                  { id: 'open', label: 'Open Settings', kind: 'link', href: SETTINGS },
                ]
              : [
                  {
                    id: 'download',
                    label: 'Download',
                    kind: 'link',
                    href: state.newest?.download ?? '',
                    primary: true,
                  },
                  { id: 'open', label: 'Open Settings', kind: 'link', href: SETTINGS },
                ],
          },
        ]
      return [
        {
          subject: newest.version,
          severity: 'info',
          title: `CrossBoard ${newest.version} is available`,
          body:
            `This board runs ${state.installed}.${released} Update it where it runs: git pull on main, then ` +
            'pnpm start. On a server, build the release and restart it.',
          buttons: [{ id: 'open', label: 'Open Settings', kind: 'link', href: SETTINGS }],
        },
      ]
    },
    actions: {
      async install() {
        await edges.updates.install()
        return { message: 'Downloading the update' }
      },
    },
  }
}

// --- 3: release due ---

/** Tickets in the Release stage for this long make a release due. */
export const RELEASE_DUE_DAYS = 3
/** This many tickets in the Release stage make a release due. */
export const RELEASE_DUE_TICKETS = 5

/** The stage tickets wait in until they are released: a done stage with the key or the name "release". */
export const releaseStageOf = (stages: Stage[]) =>
  stages.find(
    (s) =>
      s.kind === 'done' && (s.key.toLowerCase() === 'release' || s.name.trim().toLowerCase() === 'release'),
  )

const releaseType: AlertType = {
  type: 'release-due',
  // A project alert no menu page owns: tickets in the Release stage are the board's ongoing features,
  // and a release is due whether or not any other page is hidden.
  module: null,
  idea: 3,
  group: 'setup',
  label: 'Release due',
  description: `${RELEASE_DUE_TICKETS} tickets, or one for ${RELEASE_DUE_DAYS} days, are waiting in the Release stage`,
  scope: 'project',
  check(ctx) {
    if (ctx.projectId === null) return []
    const stage = releaseStageOf(listStages(ctx.projectId))
    if (!stage) return []
    const waiting = db
      .select()
      .from(schema.tickets)
      .where(
        and(
          eq(schema.tickets.projectId, ctx.projectId),
          eq(schema.tickets.status, stage.key),
          isNull(schema.tickets.archivedAt),
          isNull(schema.tickets.prId),
        ),
      )
      .all()
      .map((t) => {
        // Since it moved there; a ticket with no such move on record since it was created.
        const moved = db
          .select({ at: schema.ticketEvents.at })
          .from(schema.ticketEvents)
          .where(
            and(
              eq(schema.ticketEvents.ticketId, t.id),
              eq(schema.ticketEvents.kind, 'stage'),
              eq(schema.ticketEvents.toStage, stage.key),
            ),
          )
          .orderBy(desc(schema.ticketEvents.at))
          .get()
        const since = Date.parse(moved?.at ?? t.updatedAt)
        return { id: t.id, title: t.title, days: Math.max(0, Math.floor((ctx.now() - since) / DAY_MS)) }
      })
      .sort((a, b) => b.days - a.days || a.id - b.id)
    if (!waiting.length) return []
    const oldest = waiting[0]!.days
    if (waiting.length < RELEASE_DUE_TICKETS && oldest < RELEASE_DUE_DAYS) return []
    const n = waiting.length
    return [
      {
        severity: 'info',
        title: 'Time to cut a release',
        body: `${n} ticket${n === 1 ? ' is' : 's are'} waiting in ${escapeMarkdown(stage.name)}, the oldest for ${oldest} day${oldest === 1 ? '' : 's'}.`,
        // Only the lines shown are escaped (a title parses): the first ten, then how many more.
        details: [
          ...waiting.slice(0, 10).map((t) => `#${t.id} ${escapeMarkdown(t.title)} (${t.days} d)`),
          ...(waiting.length > 10 ? [`and ${waiting.length - 10} more`] : []),
        ],
        buttons: [
          {
            id: 'open',
            label: 'Open the tickets',
            kind: 'link',
            href: `/projects/${ctx.projectId}/features`,
          },
        ],
      },
    ]
  },
}

// --- 16: an agent token about to expire ---

/** A token with this many days left or fewer is about to expire. */
export const TOKEN_WARN_DAYS = 14

const tokenType: AlertType = {
  type: 'agent-token-expiring',
  // Board-wide: the agent tokens of the board.
  module: null,
  idea: 16,
  group: 'setup',
  label: 'Agent token about to expire',
  description: `An agent token has ${TOKEN_WARN_DAYS} days or fewer left, or has expired`,
  scope: 'board',
  snoozeOptions: [7 * DAY_MS],
  check(ctx) {
    // Per agent name, the token that lasts longest: an older one left behind does not count once a new one was made.
    const latest = new Map<string, ReturnType<typeof listAgentTokens>[number]>()
    for (const t of listAgentTokens()) {
      const known = latest.get(t.name)
      if (!known || Date.parse(t.expiresAt) > Date.parse(known.expiresAt)) latest.set(t.name, t)
    }
    const found: AlertCandidate[] = []
    for (const t of latest.values()) {
      const left = Date.parse(t.expiresAt) - ctx.now()
      if (left > TOKEN_WARN_DAYS * DAY_MS) continue
      const expired = left <= 0
      const days = Math.ceil(left / DAY_MS)
      found.push({
        subject: String(t.id),
        severity: expired ? 'problem' : 'warning',
        title: expired
          ? `The token for ${t.name} has expired`
          : `The token for ${t.name} expires in ${days} day${days === 1 ? '' : 's'}`,
        body: expired
          ? `Since ${dayOf(t.expiresAt)} its agent cannot sign in.`
          : `After ${dayOf(t.expiresAt)} its agent cannot sign in.`,
        buttons: [
          { id: 'generate', label: 'Generate new commands', kind: 'link', href: AGENTS_PAGE },
          { id: 'tokens', label: 'Open the tokens', kind: 'link', href: `${AGENTS_PAGE}#agent-tokens` },
        ],
      })
    }
    return found
  },
}

// --- 17: an update stuck in the desktop app ---

function stuckUpdateType(edges: SetupEdges): AlertType {
  return {
    type: 'desktop-update-stuck',
    // Board-wide: the desktop app's update on this machine.
    module: null,
    idea: 17,
    group: 'setup',
    label: 'Update needs a manual step',
    description:
      'The desktop app downloaded an update it could not install, or its last update check failed.',
    scope: 'board',
    applies: edges.updates.inside,
    async check() {
      const state = await edges.updates.state()
      if (state.mode !== 'desktop') return []
      // A check running (or retrying) has not answered: the alert stays as it is, rather than resolving.
      if (state.status === 'checking') throw new StateUnknown('the update check is running')
      if (state.status === 'manual' && state.manual) {
        const version = state.newest?.version
        return [
          {
            subject: 'manual',
            severity: 'warning',
            title: `${version ? `Version ${version}` : 'The update'} is downloaded but could not install itself`,
            body: 'Run this command to install it.',
            details: [escapeMarkdown(state.manual.command)],
            buttons: [
              { id: 'copy', label: 'Copy command', kind: 'copy', text: state.manual.command },
              { id: 'open', label: 'Open Settings', kind: 'link', href: SETTINGS },
            ],
          },
        ]
      }
      if (state.status === 'error')
        return [
          {
            subject: 'error',
            severity: 'warning',
            title: 'The last update check failed',
            body: escapeMarkdown(state.error ?? 'The updater gave no reason.'),
            buttons: [
              { id: 'retry', label: 'Retry', kind: 'action', primary: true },
              { id: 'open', label: 'Open Settings', kind: 'link', href: SETTINGS },
            ],
          },
        ]
      return []
    },
    actions: {
      async retry() {
        await edges.updates.check()
        return { message: 'Checking for updates', resolve: true }
      },
    },
  }
}

// --- 18: a repo without the board skills ---

/** Whether a file is there. */
const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  )

function repoWithoutSkillsType(edges: SetupEdges): AlertType {
  return {
    type: 'repo-without-skills',
    module: 'nav.repositories',
    idea: 18,
    group: 'setup',
    label: 'Repo without the board skills',
    description: 'A repo of the project has no board skill, in its own .claude folder or on this machine.',
    scope: 'project',
    stickyDismiss: true,
    async check(ctx) {
      if (ctx.projectId === null) return []
      const status = await agents.reviewSkillsStatus(ctx.projectId)
      // The user-wide copies: the review bundle, and the board skill of any client.
      if (status.global.status !== 'none') return []
      const home = edges.home()
      for (const client of AGENT_CLIENTS)
        if (await exists(path.join(agents.skillDir(client, home), 'SKILL.md'))) return []
      const found: AlertCandidate[] = []
      for (const repo of status.repos) {
        if (repo.status !== 'none') continue
        if (await exists(path.join(repo.repoPath, '.claude', 'skills', 'board', 'SKILL.md'))) continue
        const install = [
          skillInstall('claude', 'bash', agents.addressFor(true), ''),
          sessionSkillInstall('claude', 'bash', agents.addressFor(true), ''),
          reviewSkillsInstall('bash', agents.addressFor(true), '', repoClaudeDir(repo.repoPath)),
        ].join('\n')
        found.push({
          subject: String(repo.repoId),
          severity: 'warning',
          title: `${repo.repoName} has no board skill`,
          body: "Agents working there do not know the board's rules.",
          buttons: [
            { id: 'copy', label: 'Copy install commands', kind: 'copy', text: install },
            { id: 'open', label: 'Open the skills', kind: 'link', href: `${AGENTS_PAGE}#review-skills` },
          ],
        })
      }
      return found
    },
  }
}

// --- 19: a host tool is missing or broken ---

/** The oldest version of each tool the board is made for (CONTRIBUTING: Node.js 24; `packageManager`: pnpm 11). */
export const MIN_TOOL_VERSIONS: Partial<Record<ToolName, string>> = { git: '2.25', node: '24', pnpm: '11' }
const CHECKED_TOOLS: ToolName[] = ['git', 'node', 'pnpm']

/** Dotted numbers compared part by part: negative when `a` is older than `b`. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** What is wrong with a tool the board needs: missing, found but not runnable, or too old. Null when fine. */
export function toolFault(t: HostTool): { problem: string; fix: string } | null {
  if (!t.ok && t.problem && t.fix) return { problem: t.problem, fix: t.fix }
  if (t.version === null)
    return {
      problem: `${t.name} was found at ${t.path} but did not run: it printed no version`,
      fix: `run ${t.name} --version in a terminal to see why, then Check again`,
    }
  const min = MIN_TOOL_VERSIONS[t.name]
  if (min && compareVersions(t.version, min) < 0)
    return {
      problem: `${t.name} ${t.version} is older than the ${min} the board needs`,
      fix: `upgrade ${t.name} to ${min} or newer, then Check again (restart the board if its folder was not on its PATH yet)`,
    }
  return null
}

/** Whether any project has a git side: the tools serve nothing else (pull requests, branches, previews, cleanup). */
const gitSideInUse = () =>
  db
    .select({ kinds: schema.projects.kinds })
    .from(schema.projects)
    .all()
    .some((p) => hasGitSide(p.kinds))

function hostToolType(edges: SetupEdges): AlertType {
  const faults = (result: HostTools | null) =>
    (result?.tools ?? []).flatMap((t) => {
      const fault = CHECKED_TOOLS.includes(t.name) ? toolFault(t) : null
      return fault ? [{ tool: t, ...fault }] : []
    })
  return {
    type: 'host-tool-broken',
    // Board-wide: the tools on this machine.
    module: null,
    idea: 19,
    group: 'setup',
    label: 'A tool the board needs is missing',
    description: 'git, node or pnpm is missing, does not run or is older than the board needs.',
    scope: 'board',
    check: () => {
      if (!gitSideInUse()) return []
      // Not checked since a restart: nothing can be told yet, so the alert stays as it is.
      const last = edges.tools.last()
      if (!last) throw new StateUnknown('the tools have not been checked yet')
      return faults(last).map(({ tool, problem, fix }) => ({
        subject: tool.name,
        // Optional tools only limit a feature; the others break previews or branch status.
        severity: tool.optional ? 'info' : 'problem',
        title: problem,
        body: `This breaks ${tool.breaks}.`,
        details: [`Fix: ${escapeMarkdown(fix)}`],
        buttons: [{ id: 'check-again', label: 'Check again', kind: 'action', primary: true }],
      }))
    },
    actions: {
      async 'check-again'(ctx) {
        const result = await edges.tools.check()
        const still = faults(result).some((f) => f.tool.name === ctx.alert.subject)
        return { ok: !still, message: still ? 'Still not working' : 'Working now', resolve: !still }
      },
    },
  }
}

export function setupAlertTypes(edges: SetupEdges = realEdges): AlertType[] {
  return [
    skillsOutdatedType(edges),
    repoSkillsOutdatedType(),
    boardUpdateType(edges),
    releaseType,
    tokenType,
    stuckUpdateType(edges),
    repoWithoutSkillsType(edges),
    hostToolType(edges),
  ]
}

export const alertTypes: AlertType[] = setupAlertTypes()

/**
 * The resume templates: the fixed command lines the board can run to continue a ticket's work, which an
 * agent may pick by id (src/server/resume.ts). A template is code, not text: a binary, its constant
 * arguments, and a model and an effort each mapped to constant tokens. The only values that vary per
 * run are the model and the effort, both from the enums below, and a resume's session id, which must match its
 * CLI's id form; nothing an agent wrote (a title, a card, the instructions, a token) reaches the argument list
 * or the command line. The prompt goes on
 * standard input and in its file, never here.
 *
 * The complexity table, the model and effort vocabulary (the run-report enums) and every map from them to
 * a CLI's flags are in this file, and nowhere else.
 */
import { z } from 'zod'

import { COMPLEXITIES, type Complexity } from './constants'
import { claudeTier } from './runFacts'

export const TEMPLATE_IDS = ['claude-code', 'codex-exec', 'opencode-run'] as const
export type TemplateId = (typeof TEMPLATE_IDS)[number]

/** The CLI each template runs (the agent client it is): what a resume run records as its CLI. */
/**
 * The model id a template passes its CLI for a tier: the last word of the tier's flags (`gpt-5-codex` for Codex at opus).
 * It is what the run is told to run on; the CLI's own record may name another, and that one replaces it.
 */
export function modelPassed(id: TemplateId, model: Model): string {
  const args = TEMPLATES[id].model[model]
  return args[args.length - 1]
}

export const TEMPLATE_CLI: Record<TemplateId, 'claude' | 'codex' | 'opencode'> = {
  'claude-code': 'claude',
  'codex-exec': 'codex',
  'opencode-run': 'opencode',
}

export const MODELS = ['haiku', 'sonnet', 'opus'] as const
export type Model = (typeof MODELS)[number]

export const EFFORTS = ['low', 'medium', 'high'] as const
export type Effort = (typeof EFFORTS)[number]

/** Why a model and effort were chosen: the asking run's, the complexity table, or the table with the run's unrecorded. */
export const CHOICES = ['run', 'complexity', 'unrecorded'] as const
export type Choice = (typeof CHOICES)[number]

/**
 * The model and effort for each complexity when no run of the asking agent records its own. The model is
 * Haiku at every complexity: the run writes code and tests, and the investigation steps run as Opus
 * subagents of their own (src/lib/workflow.ts (ROLE_MODEL)). The effort rises with the complexity.
 */
export const COMPLEXITY_TABLE: Record<Complexity, { model: Model; effort: Effort }> = {
  low: { model: 'haiku', effort: 'medium' },
  mid: { model: 'haiku', effort: 'high' },
  high: { model: 'haiku', effort: 'high' },
  max: { model: 'haiku', effort: 'high' },
}

/** How long after an agent's question its session is still taken up: older sessions start fresh. */
export const RESUME_SESSION_MAX_HOURS = 10

/**
 * The session ids each template's CLI issues. Claude Code and Codex use UUIDs (checked against the session files
 * on the board's machine for Claude Code; Codex is not installed here). OpenCode's ids are `ses_` and then 26
 * characters: 12 lowercase hex digits and 14 base62 characters, as OpenCode 2.2.7 writes them to its store
 * (checked on a real session record, src/server/resumeSession.ts reads them from there).
 */
const SESSION_ID: Record<TemplateId, RegExp> = {
  'claude-code': /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'codex-exec': /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'opencode-run': /^ses_[0-9a-f]{12}[0-9A-Za-z]{14}$/,
}

/** Whether a value is a session id of the template's CLI: the only text that may reach a resume's argument list. */
export function isSessionId(template: unknown, value: unknown): value is string {
  return isTemplateId(template) && typeof value === 'string' && SESSION_ID[template].test(value)
}

interface Template {
  id: TemplateId
  name: string
  /** The program, looked up on the board machine's PATH. */
  binary: string
  /**
   * The arguments before the model and effort ones: the fresh form when `session` is null, else the form that
   * resumes that session (the id is checked by `isSessionId` before it gets here).
   */
  head: (session: string | null) => readonly string[]
  /** Constants appended last: the prompt's placeholder (`-` reads stdin) or a fixed message. Never agent text. */
  trailing: readonly string[]
  model: Record<Model, readonly string[]>
  effort: Record<Effort, readonly string[]>
  /** Whether the CLI takes an effort at all: when not, the effort is not passed and the row says so. */
  effortPassed: boolean
  /** The environment every run gets (constants only). */
  env: Readonly<Record<string, string>>
  /** The environment a model adds (the subagent model follows the chosen model). */
  modelEnv: Record<Model, Readonly<Record<string, string>>>
}

const NO_EFFORT = { low: [], medium: [], high: [] } as const satisfies Record<Effort, readonly string[]>
const NO_ENV = {} as const

/**
 * Fixed message for a CLI that takes no prompt on stdin: it tells the run to read the prompt from the file the
 * board names in BOARD_RESUME_PROMPT_FILE (in env). The prompt itself never reaches argv.
 */
export const PROMPT_FILE_MESSAGE =
  'Read the file named by the environment variable BOARD_RESUME_PROMPT_FILE and follow the instructions in it.'

/**
 * The templates. Claude Code's flags were checked against `claude --help` on the board's machine. Codex
 * and OpenCode are not installed on it: their flags and model ids are unverified, and are named as such
 * where the review needs them.
 */
const TEMPLATES: Record<TemplateId, Template> = {
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    binary: 'claude',
    head: (session) =>
      session === null
        ? ['-p', '--permission-mode', 'bypassPermissions']
        : ['-p', '--resume', session, '--permission-mode', 'bypassPermissions'],
    trailing: [],
    model: {
      haiku: ['--model', 'haiku'],
      sonnet: ['--model', 'sonnet'],
      opus: ['--model', 'opus'],
    },
    effort: {
      low: ['--effort', 'low'],
      medium: ['--effort', 'medium'],
      high: ['--effort', 'high'],
    },
    effortPassed: true,
    // IS_SANDBOX lets bypassPermissions run as root. CLAUDE_CODE_SUBAGENT_MODEL is not set: it would send every
    // subagent to the run's model, and the subagents name their own model (src/lib/workflow.ts (ROLE_MODEL)).
    env: { IS_SANDBOX: '1' },
    modelEnv: { haiku: NO_ENV, sonnet: NO_ENV, opus: NO_ENV },
  },
  'codex-exec': {
    id: 'codex-exec',
    name: 'Codex',
    binary: 'codex',
    // Flags from the Codex CLI reference (https://learn.chatgpt.com/docs/developer-commands?surface=cli, the page
    // developers.openai.com/codex/cli/reference redirects to): `exec`, `--approve-for-me` (automatic approval
    // review, workspace-write sandbox), `-m/--model`, and `-` ("Use - to pipe the prompt from stdin").
    // Not confirmed there: `--full-auto` and the `model_reasoning_effort` key, so no effort is passed.
    // The model ids are NOT confirmed against Codex's own list (not installed here).
    head: (session) =>
      session === null ? ['exec', '--approve-for-me'] : ['exec', 'resume', session, '--approve-for-me'],
    trailing: ['-'],
    model: {
      haiku: ['-m', 'gpt-5-mini'],
      sonnet: ['-m', 'gpt-5'],
      opus: ['-m', 'gpt-5-codex'],
    },
    effort: NO_EFFORT,
    effortPassed: false,
    env: NO_ENV,
    modelEnv: { haiku: NO_ENV, sonnet: NO_ENV, opus: NO_ENV },
  },
  'opencode-run': {
    id: 'opencode-run',
    name: 'OpenCode',
    binary: 'opencode',
    // Flags from the OpenCode docs (https://opencode.ai/docs/cli/commands.md, https://opencode.ai/v2/docs/cli/commands/):
    // `run` takes its message as a positional argument, and `-m/--model provider/model`. The docs do not say that
    // `run` reads stdin, so the prompt is read from its file through a fixed message. The model ids are NOT
    // confirmed (opencode is not installed here; `opencode models anthropic` lists them on a machine that has it).
    head: (session) => (session === null ? ['run'] : ['run', '--session', session]),
    trailing: [PROMPT_FILE_MESSAGE],
    model: {
      haiku: ['-m', 'anthropic/claude-haiku-5-5'],
      sonnet: ['-m', 'anthropic/claude-sonnet-5-5'],
      opus: ['-m', 'anthropic/claude-opus-5-5'],
    },
    effort: NO_EFFORT,
    effortPassed: false,
    env: NO_ENV,
    modelEnv: { haiku: NO_ENV, sonnet: NO_ENV, opus: NO_ENV },
  },
}

/**
 * Tokens a template argument may hold: a flag, a model id, a key=value pair, a session id (`ses_` has an
 * underscore). Nothing with a space or a shell character.
 */
const TOKEN = /^[A-Za-z0-9._=:/_-]+$/

export function isTemplateId(value: unknown): value is TemplateId {
  return typeof value === 'string' && (TEMPLATE_IDS as readonly string[]).includes(value)
}
export function parseModel(value: unknown): Model | null {
  return typeof value === 'string' && (MODELS as readonly string[]).includes(value) ? (value as Model) : null
}
export function parseEffort(value: unknown): Effort | null {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value)
    ? (value as Effort)
    : null
}

/** The program a template runs: the one place a template's binary is named (the presets read it too). */
export function templateBinary(id: TemplateId): string {
  return TEMPLATES[id].binary
}

/** The templates the Settings page and the API list: id, name, binary, and whether the CLI takes an effort. */
export function templateList() {
  return TEMPLATE_IDS.map((id) => {
    const t = TEMPLATES[id]
    return { id, name: t.name, binary: t.binary, effortPassed: t.effortPassed }
  })
}

export interface Assembled {
  id: TemplateId
  binary: string
  args: string[]
  env: Record<string, string>
  /** Whether the effort was passed (false for a CLI that takes none). */
  effortPassed: boolean
  /** The session this run resumes, null for a fresh start. */
  session: string | null
}

/**
 * The command of a template with a model and an effort: the binary, its arguments and the environment it
 * adds. `session`, when given, is the id of the session to resume and must be the template's own id form.
 * Throws on anything outside the enums or the id form, so the only values in the result are constants,
 * enum tokens and a checked session id.
 */
export function assemble(id: unknown, model: unknown, effort: unknown, session?: unknown): Assembled {
  if (!isTemplateId(id)) throw new Error(`unknown resume template: ${String(id)}`)
  const m = parseModel(model)
  const e = parseEffort(effort)
  if (!m) throw new Error(`unknown model: ${String(model)}`)
  if (!e) throw new Error(`unknown effort: ${String(effort)}`)
  const resumed = session === undefined || session === null ? null : session
  if (resumed !== null && !isSessionId(id, resumed)) throw new Error(`session id refused for ${id}`)
  const t = TEMPLATES[id]
  const args = [...t.head(resumed), ...t.model[m], ...t.effort[e]]
  for (const a of args) if (!TOKEN.test(a)) throw new Error(`resume template token refused: ${a}`)
  return {
    id,
    binary: t.binary,
    // The constant trailing tokens follow the checked ones: `-` (stdin) or the fixed prompt-file message.
    args: [...args, ...t.trailing],
    env: { ...t.env, ...t.modelEnv[m] },
    effortPassed: t.effortPassed,
    session: resumed,
  }
}

/**
 * The line a Windows shell runs for the template (its `.cmd` shim is run through the shell). Every token is
 * a constant or an enum token, checked by `assemble`, so no quoting is needed.
 */
export function commandLine(a: Assembled): string {
  return [a.binary, ...a.args].join(' ')
}

export interface ChosenModel {
  model: Model
  effort: Effort
  choice: Choice
}

/**
 * The model and effort of one resume: the asking run's when it records valid ones, else the complexity
 * table (for a CLI that cannot start subagents, high and max take the stronger model: see below). `run` is what the asking run recorded (`null`: no asking run to read), and its values are checked
 * against the enums here, so an invalid one is ignored.
 */
export function chooseModelEffort(
  complexity: unknown,
  run: { model: unknown; effort: unknown } | null,
  template: TemplateId | null = null,
): ChosenModel {
  if (typeof complexity !== 'string' || !(COMPLEXITIES as readonly string[]).includes(complexity))
    throw new Error(`unknown complexity: ${String(complexity)}`)
  // The asking run's model: a model id the board stores (claude-haiku-5-5) reads as its tier, so a Claude run keeps the
  // choice it had; any other id is no tier, and the table decides, as it does for a run that recorded no model.
  const m = parseModel(run?.model) ?? claudeTier(typeof run?.model === 'string' ? run.model : '')
  const e = parseEffort(run?.effort)
  // A CLI that cannot start subagents (Codex) runs its investigation inside the resumed session, and it cannot
  // send that to the stronger model: at high and max it takes the stronger model, even over a lighter recorded one.
  const forced = template === 'codex-exec' && (complexity === 'high' || complexity === 'max')
  // Lifted by the Codex rule, the model is the complexity's, not the run's: the row says so.
  if (run && m && e) {
    if (forced && m !== 'opus') return { model: 'opus', effort: e, choice: 'complexity' }
    return { model: m, effort: e, choice: 'run' }
  }
  const row = COMPLEXITY_TABLE[complexity as Complexity]
  if (forced) return { model: 'opus', effort: row.effort, choice: 'complexity' }
  return { ...row, choice: run ? 'unrecorded' : 'complexity' }
}

/** A template as an agent or the Settings page names it: `null` is off. */
export const TemplateChoice = z.enum(TEMPLATE_IDS).nullable()

/** The body of `PUT /api/projects/:id/resume-template` and the `set_resume_template` tool: nothing else. */
export const ResumeTemplateBody = z.object({ template: TemplateChoice }).strict()

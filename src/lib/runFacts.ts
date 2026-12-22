import { AGENT_CLIENTS, type AgentClient } from '#/lib/constants'

/**
 * The facts of a run: which CLI it ran in, and the model and the effort it ran on. Shared by the server (what a run
 * stores and reports) and the screens (what a step shows), so both read the same words.
 *
 * Where a fact came from is kept beside it: `recorded` (read from the CLI's own session record on this machine, the
 * most trusted) or `requested` (a launcher or the agent said so when it started the run). An empty value is unknown,
 * and an unknown is never guessed from the agent's name or the complexity table.
 */

/** Where a model, an effort or a CLI came from. '' is unknown. */
export const FACT_SOURCES = ['recorded', 'requested'] as const
export type FactSource = (typeof FACT_SOURCES)[number] | ''

/** The CLIs a run can name: the agent clients (Claude Code, Codex, OpenCode). */
export const RUN_CLIS = AGENT_CLIENTS
export type RunCli = AgentClient

/** A run's three facts, each with its source ('' when unknown). */
export type RunFacts = {
  model: string
  modelSource: FactSource
  effort: string
  effortSource: FactSource
  cli: string
  cliSource: FactSource
}

/**
 * A model as a CLI names it: the CLI's model id (letters, digits and `. _ : / -`), 1 to 100 characters. The aliases
 * `opus`, `sonnet` and `haiku` are ids too. Anything else is refused, so a model never carries spaces or shell text.
 */
export const MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,100}$/
export const MODEL_ID_RULE = 'letters, digits and . _ : / - (1 to 100 characters)'

/** The model a Claude Code or OpenCode record names, shown as the CLI names it with its version spelled out: `Haiku 5.5`. */
const CLAUDE_MODEL = /^(?:[a-z0-9-]+\/)?claude-(haiku|sonnet|opus|fable)-(\d+)-(\d+)$/i

/** A model as a person reads it: `claude-haiku-5-5` is `Haiku 5.5`, anything else is shown as it is. */
export function modelLabel(model: string): string {
  const m = CLAUDE_MODEL.exec(model)
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}.${m[3]}`
  return model
}

/** The name of a CLI a person reads. */
export function cliLabel(cli: string): string {
  if (cli === 'claude') return 'Claude Code'
  if (cli === 'codex') return 'Codex'
  if (cli === 'opencode') return 'OpenCode'
  return cli
}

/**
 * The source of a stored fact. A row written before the sources were kept has a value and no source: that value was
 * sent by hand, so it reads as requested. An empty value is unknown whatever its source says.
 */
export function factSource(value: string, source: string): FactSource {
  if (!value) return ''
  if (source === 'recorded' || source === 'requested') return source
  return 'requested'
}

/**
 * The model a Claude Code or OpenCode record gives, as the resume chooser reads its tier: `claude-haiku-5-5` is
 * `haiku`. A model of another family, or a free-text id, is no tier (null), so the resume table decides as before.
 */
export function claudeTier(model: string): 'haiku' | 'sonnet' | 'opus' | null {
  const m = /^(?:[a-z0-9-]+\/)?claude-(haiku|sonnet|opus)-/i.exec(model)
  return m ? (m[1].toLowerCase() as 'haiku' | 'sonnet' | 'opus') : null
}

/** The stored fields a run's facts are read from: each value and its source (a row's, or a span's and its hand-off's). */
type FactRow = Partial<
  Record<'model' | 'effort' | 'cli' | 'modelSource' | 'effortSource' | 'cliSource', string>
>

/**
 * A run's facts from the rows that carry them, in order: for each fact, the first row that names it gives the value and
 * its source (a value with no source reads as requested, see factSource). The timeline and the run reports both read a
 * run this way, so they agree: a span's own value first, then its hand-off's.
 */
export function runFactsOf(...rows: (FactRow | undefined)[]): RunFacts {
  const sourceField = { model: 'modelSource', effort: 'effortSource', cli: 'cliSource' } as const
  const fact = (f: 'model' | 'effort' | 'cli') => {
    const row = rows.find((r) => r?.[f])
    return {
      value: row?.[f] ?? '',
      source: row ? factSource(row[f] ?? '', row[sourceField[f]] ?? '') : ('' as FactSource),
    }
  }
  const model = fact('model')
  const effort = fact('effort')
  const cli = fact('cli')
  return {
    model: model.value,
    modelSource: model.source,
    effort: effort.value,
    effortSource: effort.source,
    cli: cli.value,
    cliSource: cli.source,
  }
}

/**
 * Whether two model names name the same model: equal; the same name after a provider's `/` (`anthropic/claude-haiku-5-5`
 * and `claude-haiku-5-5`); or the same Claude tier, an alias (`opus`) naming the Claude Opus model.
 */
export function sameModel(a: string, b: string): boolean {
  if (a === b) return true
  // A provider's prefix and a dated snapshot's suffix (`-20260101`) name the same model.
  const name = (m: string) =>
    m
      .slice(m.lastIndexOf('/') + 1)
      .replace(/-\d{8}$/, '')
      .toLowerCase()
  if (name(a) === name(b)) return true
  // An alias (`opus`) names a tier of the current Claude models; two full ids name the same model only when they are equal.
  const alias = (m: string) => (m === 'haiku' || m === 'sonnet' || m === 'opus' ? m : null)
  const tierOf = (m: string) => claudeTier(m)
  if (alias(a) !== null && tierOf(b) !== null) return alias(a) === tierOf(b)
  if (alias(b) !== null && tierOf(a) !== null) return alias(b) === tierOf(a)
  return false
}

/** Whether a model name is a Claude model (any tier, Fable and older generations included), an alias included. */
function isClaude(model: string): boolean {
  return (
    /(?:^|\/)claude-(?:(?:haiku|sonnet|opus|fable)-|3(?:[.-]\d+)?-(?:haiku|sonnet|opus)-|2\.\d(?:-\d{8})?$)/i.test(
      model,
    ) || ['haiku', 'sonnet', 'opus', 'fable'].includes(model)
  )
}

/**
 * Whether a recorded model may stand for a requested one when no CLI was asked for: the same model, or the same model
 * family (a Claude record for a Claude alias of another tier is the same CLI's run, only another tier was asked for).
 * A model of another family is another run's record in the folder.
 */
export function sameFamily(a: string, b: string): boolean {
  if (isClaude(a) || isClaude(b)) return isClaude(a) && isClaude(b)
  return sameModel(a, b)
}

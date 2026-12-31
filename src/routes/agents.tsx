import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate, useSearch } from '@tanstack/react-router'
import { CheckCircle2, Copy, RefreshCw, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { BackToModule } from '#/components/BackToModule'
import { AgentPicker, CopyBlock } from '#/components/AgentPicker'
import { AgentNameField, AgentTokenList, useAgentToken } from '#/components/AgentTokens'
import { FoldSummary } from '#/components/FoldSummary'
import { InfoTip } from '#/components/InfoTip'
import { PAGE_TITLE } from '#/components/PageTitle'
import { SECTION_TITLE, TitleTip } from '#/components/TitleTip'
import { SkillInstallButton, useSkillToken } from '#/components/SkillInstall'
import { Button } from '#/components/ui/button'
import { Label } from '#/components/ui/label'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Switch } from '#/components/ui/switch'
import { ReviewSkills, useShell, useSkillsStatus } from '#/components/ReviewSkills'
import { McpConnectButton, McpStatusLine } from '#/components/McpConnect'
import {
  agentNameOf,
  AGENTS,
  TOKEN_PLACEHOLDER,
  boardAddress,
  goldenRulesSkillInstall,
  mcpSetup,
  randomAgentName,
  sessionSkillInstall,
  type Shell,
  SHELLS,
  skillInstall,
} from '#/lib/agents'
import { errorMessage, get, post } from '#/lib/api'
import type { AgentClient } from '#/lib/constants'
import { copyText } from '#/lib/copyText'
import { stamp } from '#/lib/format'
import { useAnchor, useReveal } from '#/lib/reveal'
import { recall, remember, useRestoreRemembered } from '#/lib/remembered'
import type { Settings } from '#/server/agents'
import type { OpencodeConfig } from '#/server/opencodeConfig'
import type { McpStatus } from '#/server/mcpConnect'

// Whether the commands name the board's tailnet address, when it serves one (the switch "Use the Tailscale
// address"). On by default; the choice is kept in the URL and remembered in this browser, as the shell is.
const TAILNET_KEY = 'agents.tailnet'
const TAILNETS = ['on', 'off'] as const
type Tailnet = (typeof TAILNETS)[number]

// ?shell= is the shell the install lines are for (none: the one this browser remembers, else bash).
// ?tailnet= is whether the commands name the board's tailnet address (none: the one remembered, else on).
export const Route = createFileRoute('/agents')({
  component: ConnectAgents,
  validateSearch: z.object({
    shell: z.enum(SHELLS).optional().catch(undefined),
    tailnet: z.enum(TAILNETS).optional().catch(undefined),
  }),
})

type Setup = { boardUrl: string; tailnetUrl: string | null; settings: Settings; opencode: OpencodeConfig }
/** The setup of one CLI on this machine, as the status route reads it. */
type SetupStatus = { mcp: McpStatus; skills: { installed: boolean } }

/** The install card's text for each CLI: where its skills go, and which of them it reads for the review skills. */
const INSTALL_TEXT = {
  claude: 'connect.install.text',
  codex: 'connect.install.textCodex',
  opencode: 'connect.install.textOpencode',
} as const

/**
 * Automatic (the default): the board does the MCP connect and the installs with buttons. Command: the lines to
 * copy and paste, as they always were. The choice is this browser's, kept under MODE_KEY.
 */
const MODES = ['automatic', 'command'] as const
type Mode = (typeof MODES)[number]
const MODE_KEY = 'agents.mode'

/** The setup mode, read from this browser after mount (the server and the first render have none). */
function useMode() {
  const [mode, setMode] = useState<Mode>('automatic')
  useEffect(() => {
    const saved = recall(MODE_KEY, MODES)
    if (saved) setMode(saved)
  }, [])
  const pick = (next: Mode) => {
    setMode(next)
    remember(MODE_KEY, next)
  }
  return [mode, pick] as const
}

function useTailnet() {
  const { tailnet: picked } = useSearch({ strict: false })
  const navigate = useNavigate()
  const show = (value: Tailnet) =>
    navigate({ to: '.', search: (s: Record<string, unknown>) => ({ ...s, tailnet: value }), replace: true })
  useRestoreRemembered(TAILNET_KEY, picked, TAILNETS, show)
  const pick = (on: boolean) => {
    const value: Tailnet = on ? 'on' : 'off'
    show(value)
    remember(TAILNET_KEY, value)
  }
  return [(picked ?? 'on') === 'on', pick] as const
}

/** The switch that picks the tailnet address, with its label and a hint naming the address it changes to. */
function TailnetSwitch({
  address,
  on,
  disabled,
  onChange,
}: {
  address: string
  on: boolean
  disabled: boolean
  onChange: (on: boolean) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  return (
    <div className="flex items-center gap-3">
      <Switch id={id} checked={on} disabled={disabled} onCheckedChange={onChange} />
      <div className="flex min-w-0 items-center gap-1">
        <Label htmlFor={id} className="text-sm font-medium">
          {t('connect.tailnet.label')}
        </Label>
        <InfoTip
          label={t('infoTip.about', { name: t('connect.tailnet.label') })}
          text={t('connect.tailnet.hint', { address })}
        />
      </div>
    </div>
  )
}

function ConnectAgents() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data: setup } = useQuery({
    queryKey: ['agent-setup'],
    queryFn: () => get<Setup>('/api/agent-setup'),
  })
  const [client, setClient] = useState<AgentClient | null>(null)
  const [shell, pickShell] = useShell()
  const [mode, pickMode] = useMode()
  const [tailnetOn, pickTailnet] = useTailnet()
  // The tailnet address is in use when the switch is on and the board serves one (the switch is shown then).
  const viaTailnet = tailnetOn && Boolean(setup?.tailnetUrl)
  // A Connect request in flight: the mode switch waits for its answer, so the answer lands on the button that asked.
  const [connecting, setConnecting] = useState(false)
  // An Install in flight holds the page still too: its answer lands on the button that asked, as Connect's does.
  // Each install in flight counts: the board skill and the review skills can both be pending, and the hold lasts until both answer.
  const [installs, setInstalls] = useState(0)
  const installing = installs > 0
  const setInstalling = useCallback((pending: boolean) => setInstalls((n) => n + (pending ? 1 : -1)), [])
  const holding = connecting || installing
  // The agent's name, the token's name: a random one on each open and each CLI change, whatever is typed wins.
  const [name, setName] = useState(randomAgentName)
  // The agent token the first copy of an MCP line made under this name: shown once, never stored here.
  const agentToken = useAgentToken(agentNameOf(name))
  const token = agentToken.shown?.token ?? ''
  // The install lines' own credential: short-lived, minted by the first copy, carried by every line after.
  const { made: skillToken, copyLine } = useSkillToken()
  const skillTokenValue = skillToken?.token ?? ''
  const reviewStatus = useSkillsStatus()
  const reviewInstalled =
    reviewStatus.data?.global.status === 'current' || reviewStatus.data?.global.status === 'outdated'
  useEffect(() => {
    if (setup && !client) setClient(setup.settings.defaultAgent)
  }, [setup, client])
  // What is set up for the picked CLI on this machine: read when the page opens, the CLI changes and an action ends.
  const setupStatus = useQuery({
    queryKey: ['agent-setup-status', client, viaTailnet],
    queryFn: () => get<SetupStatus>(`/api/agent-setup/status?client=${client}&tailnet=${viaTailnet ? 1 : 0}`),
    enabled: Boolean(client),
  })
  const readSetup = () => {
    setupStatus.refetch()
    // A token the connect made shows in the list at once.
    queryClient.invalidateQueries({ queryKey: ['agent-tokens'] })
  }
  const skill = useQuery({
    queryKey: ['agent-skill', client, viaTailnet],
    queryFn: async () => {
      const r = await fetch(`/api/agent-setup/skill?client=${client}&tailnet=${viaTailnet ? 1 : 0}`)
      if (!r.ok) throw new Error(`${r.status} ${r.statusText}`)
      return r.text()
    },
    enabled: Boolean(client),
  })
  // A link into a section (#agent-tokens, #review-skills) lands on it on an in-app navigation too.
  useReveal(useAnchor(), { ready: setup !== undefined && client !== null })
  if (!setup || !client) return null
  const agent = AGENTS[client]
  // Every address the page writes: the tailnet one while the switch is on, else the board's own.
  const addr = boardAddress(setup, viaTailnet)
  const mcp = mcpSetup(client, addr, token)
  const mcpCopy = () => agentToken.copyLine((tok) => mcpSetup(client, addr, tok).text)
  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-2">
        <BackToModule />
        <h1 className={PAGE_TITLE}>{t('connect.title')}</h1>
      </div>

      <AgentPicker
        disabled={holding}
        value={client}
        onChange={(c) => {
          // A token is one agent's: another CLI starts again from a new name, with no token.
          setClient(c)
          agentToken.reset()
          setName(randomAgentName())
        }}
      />

      {client === 'opencode' && (
        <OpencodeDelegation config={setup.opencode} automatic={mode === 'automatic'} />
      )}

      <AgentNameField name={name} onName={setName} token={mode === 'command' ? agentToken.shown : null} />

      {setup.tailnetUrl && (
        <TailnetSwitch address={addr} on={tailnetOn} disabled={holding} onChange={pickTailnet} />
      )}

      <div className="flex flex-wrap items-center gap-3">
        <span className={`text-sm ${mode === 'automatic' ? 'font-medium' : 'text-muted-foreground'}`}>
          {t('connect.mode.automatic')}
        </span>
        <Switch
          aria-label={t('connect.mode.label')}
          checked={mode === 'command'}
          disabled={holding}
          onCheckedChange={(on) => pickMode(on ? 'command' : 'automatic')}
        />
        <span className={`text-sm ${mode === 'command' ? 'font-medium' : 'text-muted-foreground'}`}>
          {t('connect.mode.command')}
        </span>
      </div>

      <section className="space-y-2">
        <h2 className={SECTION_TITLE}>{t('connect.step1.title')}</h2>
        {mode === 'automatic' ? (
          <>
            <McpStatusLine
              status={setupStatus.data?.mcp}
              agent={agent.label}
              error={setupStatus.error ? errorMessage(setupStatus.error) : undefined}
            />
            {/* Keyed by the CLI and the address: another CLI's answer, or the answer for the other address, is never shown. */}
            <McpConnectButton
              key={`${client}-${viaTailnet}`}
              client={client}
              name={agentNameOf(name)}
              agent={agent.label}
              tailnet={viaTailnet}
              onDone={readSetup}
              onPendingChange={setConnecting}
              help={t('connect.mcp.intro', { agent: agent.label })}
            />
          </>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {mcp.kind === 'command' ? (
                t('connect.step1.command')
              ) : (
                <Trans
                  i18nKey={client === 'opencode' ? 'connect.step1.configOpencode' : 'connect.step1.config'}
                  values={{ file: agent.mcpFile }}
                  components={{ code: <code className="rounded bg-muted px-1" /> }}
                />
              )}
            </p>
            <CopyBlock text={mcp.text} onCopy={mcpCopy} />
          </>
        )}
      </section>

      {mode === 'automatic' ? (
        <section id="review-skills" className="scroll-mt-16 space-y-2">
          <TitleTip
            heading={t('connect.install.title')}
            about={
              <Trans
                i18nKey={INSTALL_TEXT[client]}
                values={{ agent: agent.label }}
                components={{ code: <code /> }}
              />
            }
            className={SECTION_TITLE}
          />
          <p className="text-xs text-muted-foreground">{t('connect.install.replaces')}</p>
          {/* Keyed by the CLI and the address: the install answer is reset when the address choice changes. */}
          <SkillInstallButton
            key={`${client}-${viaTailnet}`}
            kind="all"
            client={client}
            tailnet={viaTailnet}
            installed={setupStatus.data?.skills.installed ?? false}
            onDone={readSetup}
            onPendingChange={setInstalling}
          />
        </section>
      ) : (
        <>
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <TitleTip
                heading={t('connect.install.title')}
                about={
                  <Trans
                    i18nKey={
                      client === 'codex'
                        ? 'connect.step2.textCodex'
                        : client === 'opencode'
                          ? 'connect.step2.textOpencode'
                          : 'connect.step2.text'
                    }
                    values={{
                      path: `${shell === 'bash' ? agent.skillDir.unix : agent.skillDir.windows}/SKILL.md`,
                      agent: agent.label,
                    }}
                    components={{ code: <code /> }}
                  />
                }
                className={SECTION_TITLE}
              />
              <Tabs value={shell} onValueChange={(v) => pickShell(v as Shell)}>
                <TabsList>
                  {/* i18n-ignore: shell names */}
                  <TabsTrigger value="bash">bash / zsh</TabsTrigger>
                  {/* i18n-ignore: shell name */}
                  <TabsTrigger value="powershell">PowerShell</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
            <CopyBlock
              text={skillInstall(client, shell, addr, skillTokenValue)}
              onCopy={() => copyLine((tok) => skillInstall(client, shell, addr, tok))}
            />
            {skillToken && (
              <p role="status" className="text-xs text-muted-foreground">
                <Trans
                  i18nKey="connect.step2.tokenNote"
                  values={{ at: stamp(skillToken.expiresAt) }}
                  components={{ time: <time dateTime={skillToken.expiresAt} /> }}
                />
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {/* Keyed by the CLI and the address: the install answer is reset when the address choice changes. */}
              <SkillInstallButton
                key={`${client}-${viaTailnet}`}
                kind="skill"
                client={client}
                tailnet={viaTailnet}
                onPendingChange={setInstalling}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!skill.data}
                onClick={() => skill.data && copyText(skill.data, t('connect.step2.skillCopied'))}
              >
                <Copy data-icon="inline-start" /> {t('connect.step2.copySkill')}
              </Button>
              {skill.error && <span className="text-xs text-destructive">{errorMessage(skill.error)}</span>}
            </div>
            {skill.data && (
              <details className="rounded-md border">
                <FoldSummary className="w-full px-3 py-2 text-xs">
                  {t('connect.step2.previewSkill')}
                </FoldSummary>
                <pre className="max-h-96 overflow-auto border-t p-3 font-mono text-xs whitespace-pre-wrap">
                  {skill.data}
                </pre>
              </details>
            )}
            <CopyBlock
              heading={
                <>
                  {/* i18n-ignore: the skill's own name */}
                  <code className="font-medium">/session</code>
                  <InfoTip
                    label={t('infoTip.about', { name: '/session' })}
                    text={
                      <Trans
                        i18nKey="connect.step2.session"
                        components={{ code: <code className="rounded bg-muted px-1" /> }}
                      />
                    }
                  />
                </>
              }
              text={sessionSkillInstall(client, shell, addr, skillTokenValue)}
              onCopy={() => copyLine((tok) => sessionSkillInstall(client, shell, addr, tok))}
            />
            <CopyBlock
              heading={
                <>
                  {/* i18n-ignore: the skill's own name */}
                  <code className="font-medium">/golden-rules</code>
                  <InfoTip
                    label={t('infoTip.about', { name: '/golden-rules' })}
                    text={
                      <Trans
                        i18nKey="connect.step2.goldenRules"
                        components={{ code: <code className="rounded bg-muted px-1" /> }}
                      />
                    }
                  />
                </>
              }
              text={goldenRulesSkillInstall(client, shell, addr, skillTokenValue)}
              onCopy={() => copyLine((tok) => goldenRulesSkillInstall(client, shell, addr, tok))}
            />
          </section>

          <section id="review-skills" className="scroll-mt-16 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <TitleTip
                heading={t('connect.step3.title')}
                about={
                  <>
                    <Trans i18nKey="skills.intro" components={{ code: <code /> }} />{' '}
                    {!skillTokenValue && (
                      <Trans
                        i18nKey="skills.placeholderNote"
                        values={{ placeholder: TOKEN_PLACEHOLDER }}
                        components={{ code: <code /> }}
                      />
                    )}
                  </>
                }
                className={SECTION_TITLE}
              />
              <SkillInstallButton
                kind="review-skills"
                installed={reviewInstalled}
                onPendingChange={setInstalling}
              />
            </div>
            <ReviewSkills
              boardUrl={addr}
              token={skillTokenValue}
              copyLine={copyLine}
              shell={shell}
              onShellChange={pickShell}
            />
          </section>
        </>
      )}

      <AgentTokenList />
    </div>
  )
}

/**
 * Whether OpenCode can run a subagent from inside a subagent, read from its config on the board's machine:
 * off (the default) with the snippet that turns it on and the file it read, on with the depth and where it
 * came from, or a file that could not be read. "Check again" re-reads it after the human edits the file;
 * the board never writes it.
 */
function OpencodeDelegation({ config, automatic }: { config: OpencodeConfig; automatic: boolean }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  // Automatic: the board writes the setting itself. Its answer names the file, or why it could not.
  const [reason, setReason] = useState<string | null>(null)
  // A second press before the first answer comes back is not a second write; the on card takes the focus after it.
  const pressing = useRef(false)
  const onCard = useRef<HTMLElement>(null)
  const reasonBox = useRef<HTMLParagraphElement>(null)
  const [turnedOn, setTurnedOn] = useState(false)
  const turnOn = useMutation({
    mutationFn: () =>
      post<{ file: string; changed: boolean; reason?: string }>('/api/agent-setup/opencode-delegation'),
    onSuccess: (r) => {
      setReason(r.reason ?? null)
      setTurnedOn(true)
      // A refusal changed nothing: the card keeps its reason and its focus, and is not read again.
      if (r.changed || !r.reason) check.mutate()
    },
    onError: (err) => setReason(errorMessage(err)),
  })
  const pressTurnOn = () => {
    if (pressing.current) return
    pressing.current = true
    turnOn.mutate(undefined, { onSettled: () => (pressing.current = false) })
  }
  useEffect(() => {
    if (turnedOn && config.set) onCard.current?.focus()
    else if (reason) reasonBox.current?.focus()
  }, [turnedOn, config.set, reason])
  const check = useMutation({
    mutationFn: () => post<OpencodeConfig>('/api/agent-setup/opencode-check'),
    onSuccess: (opencode) => {
      queryClient.setQueryData<Setup>(['agent-setup'], (old) => (old ? { ...old, opencode } : old))
      // A refusal from Turn on no longer applies once Check again reads the depth as set.
      if (opencode.set && opencode.depth === 2) setReason(null)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  /** The file it was read from. */
  const readFrom = (
    <Trans
      i18nKey="connect.opencode.readFrom"
      values={{ source: config.source }}
      components={{ code: <code /> }}
    />
  )
  const again = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={t('connect.opencode.checkAria')}
      disabled={check.isPending}
      onClick={() => check.mutate()}
    >
      <RefreshCw data-icon="inline-start" className={check.isPending ? 'animate-spin' : ''} />{' '}
      {t('connect.checkAgain')}
    </Button>
  )

  if (config.error && !config.set)
    return (
      <section
        aria-label={t('connect.opencode.section')}
        className="flex items-start gap-2 rounded-md border border-rose-300/60 bg-rose-50 p-3 text-rose-950 dark:border-rose-400/20 dark:bg-rose-950/40 dark:text-rose-100"
      >
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-medium">{t('connect.opencode.readFailed')}</p>
          <p className="text-xs [overflow-wrap:anywhere]">{config.error}</p>
          <p className="text-xs">{t('connect.opencode.readFailedText')}</p>
          {config.ignoredDeprecated && <IgnoredDeprecated source={config.ignoredDeprecated} />}
          {again}
        </div>
      </section>
    )

  if (config.set)
    return (
      <section
        ref={onCard}
        tabIndex={-1}
        aria-label={t('connect.opencode.section')}
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
      >
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-1.5 text-sm">
            <CheckCircle2 className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
            <span>{t('connect.opencode.on', { depth: config.depth })}</span>
            <InfoTip label={t('infoTip.about', { name: t('connect.opencode.section') })} text={readFrom} />
          </p>
          {config.error && (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{config.error}</p>
          )}
          {config.ignoredDeprecated && (
            <IgnoredDeprecated source={config.ignoredDeprecated} className="text-muted-foreground" />
          )}
          {reason && (
            <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {reason}
            </p>
          )}
        </div>
        {again}
      </section>
    )

  return (
    <section
      aria-label={t('connect.opencode.section')}
      className="rounded-md border border-amber-300/60 bg-amber-50 p-3 text-amber-950 dark:border-amber-400/20 dark:bg-amber-950/40 dark:text-amber-100"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="text-sm font-medium">{t('connect.opencode.off')}</p>
          {automatic ? (
            <>
              {config.ignoredDeprecated && <IgnoredDeprecated source={config.ignoredDeprecated} />}
              <div className="flex items-center gap-1.5">
                <Button variant="outline" size="sm" disabled={turnOn.isPending} onClick={pressTurnOn}>
                  {t('connect.opencode.turnOn')}
                </Button>
                <InfoTip
                  label={t('infoTip.about', { name: t('connect.opencode.turnOn') })}
                  text={
                    <>
                      {t('connect.opencode.autoText')} {readFrom}
                    </>
                  }
                />
              </div>
              {reason && (
                <p
                  ref={reasonBox}
                  tabIndex={-1}
                  role="alert"
                  className="text-xs text-destructive [overflow-wrap:anywhere]"
                >
                  {reason}
                </p>
              )}
            </>
          ) : (
            <>
              <p className="text-xs [overflow-wrap:anywhere]">
                <Trans
                  i18nKey="connect.opencode.offText"
                  values={{ source: config.source }}
                  components={{ code: <code className="rounded bg-black/10 px-1 dark:bg-white/10" /> }}
                />
              </p>
              {config.ignoredDeprecated && <IgnoredDeprecated source={config.ignoredDeprecated} />}
              <CopyBlock
                text={'"experimental": { "subagent_depth": 2 }'}
                label={t('connect.opencode.copySnippet')}
              />
            </>
          )}
          {again}
        </div>
      </div>
    </section>
  )
}

/**
 * OpenCode v2.2.5 drops the top-level `subagent_depth` as an unsupported legacy setting: a document that
 * still has it looks configured but does nothing. Say where it is, so the human moves it into the
 * `experimental` block the card reads.
 */
function IgnoredDeprecated({ source, className = '' }: { source: string; className?: string }) {
  return (
    <p className={`text-xs [overflow-wrap:anywhere] ${className}`}>
      <Trans
        i18nKey="connect.opencode.deprecated"
        values={{ source }}
        components={{ code: <code className="rounded bg-black/10 px-1 font-mono dark:bg-white/10" /> }}
      />
    </p>
  )
}

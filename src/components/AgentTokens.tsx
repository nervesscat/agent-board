import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import { useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { RoleBadge } from '#/components/Actor'
import { InfoTip } from '#/components/InfoTip'
import { SECTION_TITLE } from '#/components/TitleTip'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import { CODE_FIELD } from '#/lib/codeField'
import { AGENT_TOKEN_NAME, agentNameOf } from '#/lib/agents'
import { del, errorMessage, get, post } from '#/lib/api'
import { ago, stamp } from '#/lib/format'
import type { AgentTokenRow, NewAgentToken } from '#/server/tokens'

const TOKENS = ['agent-tokens']

/**
 * The agent's token for the commands on this page, made by the first copy of one of its MCP lines and carried
 * by every copy after it, under the name the name field holds. A copy under another name makes another; a
 * CLI switch calls `reset`, so the next one starts with no token. Nothing is made on load, and the token is
 * shown on the page only once it exists (`shown`): the line keeps its placeholder until then, but the text a
 * copy puts on the clipboard always carries the real token. The board keeps only its hash.
 */
export function useAgentToken(name: string) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [made, setMade] = useState<NewAgentToken | null>(null)
  // The same, for a copy pressed before the page has re-rendered with the answer.
  const current = useRef<NewAgentToken | null>(null)
  const inFlight = useRef<{ name: string; promise: Promise<NewAgentToken> } | null>(null)
  const mint = useMutation({
    mutationFn: (agentName: string) => post<NewAgentToken>('/api/agent-tokens', { name: agentName }),
    onSuccess: (token) => {
      current.current = token
      setMade(token)
    },
    // The list shows a new token whatever happens to this page.
    onSettled: () => qc.invalidateQueries({ queryKey: TOKENS }),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const { mutateAsync } = mint
  /**
   * The text of one MCP line to put on the clipboard, built with this page's token: made now when the page has
   * none under this name. Null when the name is no agent's name (nothing is copied) or the token could not be made.
   */
  const copyLine = async (build: (token: string) => string): Promise<string | null> => {
    const agentName = name.trim()
    if (!AGENT_TOKEN_NAME.test(agentName)) {
      toast.error(t('connect.generate.nameInvalid'))
      return null
    }
    if (current.current?.name === agentName) return build(current.current.token)
    try {
      if (inFlight.current?.name !== agentName) {
        const entry = {
          name: agentName,
          promise: mutateAsync(agentName).finally(() => {
            if (inFlight.current === entry) inFlight.current = null
          }),
        }
        inFlight.current = entry
      }
      return build((await inFlight.current.promise).token)
    } catch {
      return null
    }
  }
  const reset = () => {
    current.current = null
    inFlight.current = null
    setMade(null)
  }
  // Only a token under the name the field holds now is the page's (a renamed one is not shown).
  const shown = made && made.name === name.trim() ? made : null
  return { shown, copyLine, reset }
}

/**
 * The agent's name: the field the token is made under, editable. It starts with a random two-word name each
 * time the page opens or the CLI changes (the page picks it), and whatever the person types wins. `token` is
 * the token a copy made under this name, shown once.
 */
export function AgentNameField({
  name,
  onName,
  token,
}: {
  name: string
  onName: (name: string) => void
  token: NewAgentToken | null
}) {
  const { t } = useTranslation()
  const called = agentNameOf(name)
  const valid = AGENT_TOKEN_NAME.test(called)
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <Label htmlFor="agent-token-name">{t('connect.generate.agentName')}</Label>
        <InfoTip
          label={t('infoTip.about', { name: t('connect.generate.agentName') })}
          text={<Trans i18nKey="connect.generate.intro" components={{ strong: <strong /> }} />}
        />
      </div>
      <Input
        id="agent-token-name"
        {...CODE_FIELD}
        value={name}
        maxLength={40}
        onChange={(e) => onName(e.target.value)}
        className="max-w-48 font-mono md:text-xs"
        aria-invalid={!valid}
      />
      <p className="text-xs text-muted-foreground empty:hidden" role="status">
        {token ? (
          <Trans
            i18nKey={
              token.role === 'orchestrator'
                ? 'connect.generate.newOrchestrator'
                : 'connect.generate.newWorker'
            }
            values={{ name: token.name, until: stamp(token.expiresAt) }}
            components={{ strong: <strong /> }}
          />
        ) : (
          valid && called !== name.trim() && t('projectAgents.called', { name: called })
        )}
      </p>
    </div>
  )
}

/** The agent tokens not revoked, with when each was made, last used and expires, and Revoke. */
export function AgentTokenList() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const tokens = useQuery({ queryKey: TOKENS, queryFn: () => get<AgentTokenRow[]>('/api/agent-tokens') })
  const revoke = useMutation({
    mutationFn: (id: number) => del(`/api/agent-tokens/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: TOKENS }),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const now = Date.now()
  return (
    <section id="agent-tokens" className="scroll-mt-16 space-y-2" aria-labelledby="agent-tokens-title">
      <h2 id="agent-tokens-title" className={SECTION_TITLE}>
        {t('tokens.title')}
      </h2>
      {tokens.error && <p className="text-xs text-destructive">{errorMessage(tokens.error)}</p>}
      {tokens.data?.length === 0 && <p className="text-xs text-muted-foreground">{t('tokens.none')}</p>}
      {!!tokens.data?.length && (
        <ul className="divide-y rounded-lg border text-sm" aria-label={t('tokens.title')}>
          {tokens.data.map((tk) => {
            const expired = Date.parse(tk.expiresAt) <= now
            const used = tk.lastUsedAt
              ? t('tokens.lastUsed', { when: ago(tk.lastUsedAt) })
              : t('tokens.neverUsed')
            return (
              <li key={tk.id} className="flex items-center gap-3 px-3 py-2">
                <KeyRound className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium">
                    {tk.name}
                    <RoleBadge role={tk.role} />
                  </div>
                  {expired ? (
                    <div className="text-xs text-muted-foreground">
                      {t('tokens.metaExpired', {
                        made: ago(tk.createdAt),
                        used,
                        at: stamp(tk.expiresAt),
                      })}
                    </div>
                  ) : (
                    <Tip
                      content={t('tokens.meta', {
                        made: ago(tk.createdAt),
                        used,
                        at: stamp(tk.expiresAt),
                      })}
                    >
                      <span className="text-xs text-muted-foreground">{used}</span>
                    </Tip>
                  )}
                </div>
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('tokens.revokeAria', { name: tk.name, when: ago(tk.createdAt) })}
                      />
                    }
                  >
                    {t('connect.revoke')}
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('tokens.revokeTitle', { name: tk.name })}</AlertDialogTitle>
                      <AlertDialogDescription>{t('tokens.revokeText')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => revoke.mutate(tk.id)}>
                        {t('connect.revoke')}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

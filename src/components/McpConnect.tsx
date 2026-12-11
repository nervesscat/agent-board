import { useMutation } from '@tanstack/react-query'
import { CheckCircle2, Plug, RefreshCw, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { Button } from '#/components/ui/button'
import { AGENT_TOKEN_NAME } from '#/lib/agents'
import { ApiError, errorMessage, post } from '#/lib/api'
import type { AgentClient } from '#/lib/constants'
import { stamp } from '#/lib/format'
import type { McpConnectResult, McpStatus } from '#/server/mcpConnect'

/**
 * Where the board's MCP server is set up in this CLI on the board's machine, read when the page opens and after
 * each change: connected (and the file it is in), not connected yet, another entry at another address, or the CLI
 * not installed. It changes nothing; Connect does.
 */
export function McpStatusLine({
  status,
  agent,
  error,
}: {
  status: McpStatus | undefined
  agent: string
  /** The read's failure, when it has one: the line says so rather than that it is still checking. */
  error?: string
}) {
  const { t } = useTranslation()
  const box = 'text-xs text-muted-foreground [overflow-wrap:anywhere]'
  if (error)
    return (
      <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
        {error}
      </p>
    )
  if (!status) return <p className={box}>{t('connect.status.checking', { agent })}</p>
  if (status.cli === 'missing') return <p className={box}>{t('connect.status.missing', { agent })}</p>
  if (status.entry === 'connected')
    return (
      <p className={box}>
        {status.file ? (
          <Trans
            i18nKey="connect.status.connectedIn"
            values={{ file: status.file }}
            components={{ code: <code className="rounded bg-muted px-1" /> }}
          />
        ) : (
          t('connect.status.connected', { agent })
        )}
      </p>
    )
  if (status.entry === 'stale') return <p className={box}>{t('connect.status.stale')}</p>
  if (status.entry === 'disabled') return <p className={box}>{t('connect.status.disabled')}</p>
  // The reason names the file, as Connect's does; the generic line is there when no file is known.
  if (status.entry === 'other') return <p className={box}>{status.reason ?? t('connect.status.other')}</p>
  if (status.entry === 'none') return <p className={box}>{t('connect.status.not')}</p>
  // The config file cannot be read as config: the reason says which, and what to do.
  return (
    <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
      {status.reason}
    </p>
  )
}

/**
 * Connect step 1 in Automatic mode: the board registers its MCP server with the CLI the page picked, on the
 * board's machine (POST /api/agent-setup/mcp/connect), so no line is copied. The token it makes is named `name`,
 * the page's name field. The answer says connected (where, and to start a new session), already connected, or
 * failed with why and what to do next; a failed answer is a box with the reason and a retry.
 */
export function McpConnectButton({
  client,
  name,
  agent,
  tailnet = false,
  onDone,
  onPendingChange,
  help,
}: {
  client: AgentClient
  name: string
  agent: string
  /** Register the server at the board's tailnet address rather than its own (the page's switch). */
  tailnet?: boolean
  /** Called once an answer came back, so the status line reads the machine again. */
  onDone?: () => void
  /** Told when its request starts and ends (and that it ends when the button goes away), so the page holds still meanwhile. */
  onPendingChange?: (pending: boolean) => void
  /** The helper text behind an info icon beside the button, while it is there. */
  help?: ReactNode
}) {
  const { t } = useTranslation()
  const valid = AGENT_TOKEN_NAME.test(name.trim())
  const [result, setResult] = useState<McpConnectResult | null>(null)
  const [failure, setFailure] = useState<{ message: string; status: number } | null>(null)
  // A second press before the first answer comes back is not a second connect.
  const pressing = useRef(false)
  const answerBox = useRef<HTMLDivElement>(null)
  const connect = useMutation({
    mutationFn: () =>
      post<McpConnectResult>('/api/agent-setup/mcp/connect', { client, name: name.trim(), tailnet }),
    onSuccess: (r) => {
      setResult(r)
      setFailure(null)
      onDone?.()
    },
    onError: (err) => {
      setResult(null)
      setFailure({ message: errorMessage(err), status: err instanceof ApiError ? err.status : 0 })
      onDone?.()
    },
  })
  const where = result?.file ? (
    <p className="text-xs opacity-80 [overflow-wrap:anywhere]">
      <Trans
        i18nKey="connect.mcp.where"
        values={{ file: result.file }}
        components={{ code: <code className="rounded bg-black/10 px-1 dark:bg-white/10" /> }}
      />
    </p>
  ) : null
  const press = () => {
    if (pressing.current || !valid) return
    pressing.current = true
    connect.mutate(undefined, { onSettled: () => (pressing.current = false) })
  }
  // An answer takes the focus, so a keyboard user hears it and goes on from it (the button they pressed is gone).
  useEffect(() => {
    if (result || failure) answerBox.current?.focus()
  }, [result, failure])
  useEffect(() => {
    onPendingChange?.(connect.isPending)
    return () => onPendingChange?.(false)
  }, [connect.isPending, onPendingChange])
  return (
    <div className="space-y-2">
      {!result && !failure && (
        <>
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              disabled={!valid}
              aria-disabled={connect.isPending || undefined}
              className={connect.isPending ? 'pointer-events-none opacity-50' : undefined}
              onClick={press}
            >
              {connect.isPending ? (
                <RefreshCw data-icon="inline-start" className="animate-spin" aria-hidden />
              ) : (
                <Plug data-icon="inline-start" />
              )}{' '}
              {t('connect.mcp.connect')}
            </Button>
            {help !== undefined && (
              <InfoTip label={t('infoTip.about', { name: t('connect.mcp.connect') })} text={help} />
            )}
          </div>
          {!valid && <p className="text-xs text-destructive">{t('connect.generate.nameInvalid')}</p>}
        </>
      )}
      {result?.status === 'connected' && (
        <div
          ref={answerBox}
          tabIndex={-1}
          role="status"
          aria-label={t('connect.mcp.connectedAria')}
          className="flex items-start gap-2 rounded-md border border-emerald-300/60 bg-emerald-50 p-3 text-emerald-950 dark:border-emerald-400/20 dark:bg-emerald-950/40 dark:text-emerald-100"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">{t('connect.mcp.connected', { agent })}</p>
            {where}
            <p className="text-xs">{t('connect.mcp.restart', { agent })}</p>
            <p className="text-xs opacity-80">{t('connect.mcp.at', { at: stamp(result.at) })}</p>
          </div>
        </div>
      )}
      {result?.status === 'already' && (
        <div
          ref={answerBox}
          tabIndex={-1}
          role="status"
          aria-label={t('connect.mcp.alreadyAria')}
          className="flex items-start gap-2 rounded-md border p-3"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">{t('connect.mcp.already', { agent })}</p>
            <p className="text-xs opacity-80">{t('connect.mcp.at', { at: stamp(result.at) })}</p>
          </div>
        </div>
      )}
      {(result?.status === 'failed' || failure) && (
        <div
          ref={answerBox}
          tabIndex={-1}
          role="alert"
          aria-label={t('connect.mcp.failedAria')}
          className="flex items-start gap-2 rounded-md border border-rose-300/60 bg-rose-50 p-3 text-rose-950 dark:border-rose-400/20 dark:bg-rose-950/40 dark:text-rose-100"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-sm font-medium">{t('connect.mcp.failed')}</p>
            <p className="text-xs [overflow-wrap:anywhere]">{failure?.message ?? result?.reason}</p>
            <p className="text-xs">{t('connect.mcp.failedHint')}</p>
            <Button variant="outline" size="sm" disabled={!valid} onClick={press}>
              <RefreshCw data-icon="inline-start" className={connect.isPending ? 'animate-spin' : ''} />{' '}
              {t('connect.mcp.retry')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

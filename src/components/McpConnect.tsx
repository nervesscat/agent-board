import { useMutation } from '@tanstack/react-query'
import { CheckCircle2, Plug, RefreshCw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { ApiError, errorMessage, post } from '#/lib/api'
import { stamp } from '#/lib/format'
import { AGENT_TOKEN_NAME } from '#/lib/agents'
import type { McpConnectResult } from '#/server/mcpConnect'

/**
 * Connect step 1 in Automatic mode: the board registers its MCP server with Claude Code on the board's
 * machine (POST /api/agent-setup/mcp/connect), so no line is copied. The token it makes is named `name`, the
 * page's name field. The answer says connected, already connected, or failed with why; a failed answer is a
 * box with the reason and a retry.
 */
export function McpConnectButton({ name }: { name: string }) {
  const { t } = useTranslation()
  const valid = AGENT_TOKEN_NAME.test(name.trim())
  const [result, setResult] = useState<McpConnectResult | null>(null)
  const [failure, setFailure] = useState<{ message: string; status: number } | null>(null)
  const connect = useMutation({
    mutationFn: () => post<McpConnectResult>('/api/agent-setup/mcp/connect', { name: name.trim() }),
    onMutate: () => setFailure(null),
    onSuccess: (r) => setResult(r),
    onError: (err) => {
      setResult(null)
      setFailure({ message: errorMessage(err), status: err instanceof ApiError ? err.status : 0 })
    },
  })
  return (
    <div className="space-y-2">
      {!result && !failure && (
        <Button size="sm" disabled={connect.isPending || !valid} onClick={() => connect.mutate()}>
          <Plug data-icon="inline-start" /> {t('connect.mcp.connect')}
        </Button>
      )}
      {result?.status === 'connected' && (
        <div
          role="status"
          aria-label={t('connect.mcp.connectedAria')}
          className="flex items-start gap-2 rounded-md border border-emerald-300/60 bg-emerald-50 p-3 text-emerald-950 dark:border-emerald-400/20 dark:bg-emerald-950/40 dark:text-emerald-100"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">{t('connect.mcp.connected')}</p>
            <p className="text-xs opacity-80">{t('connect.mcp.at', { at: stamp(result.at) })}</p>
          </div>
        </div>
      )}
      {result?.status === 'already' && (
        <div
          role="status"
          aria-label={t('connect.mcp.alreadyAria')}
          className="flex items-start gap-2 rounded-md border p-3"
        >
          <CheckCircle2
            className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            aria-hidden
          />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-medium">{t('connect.mcp.already')}</p>
            <p className="text-xs opacity-80">{t('connect.mcp.at', { at: stamp(result.at) })}</p>
          </div>
        </div>
      )}
      {(result?.status === 'failed' || failure) && (
        <div
          role="alert"
          aria-label={t('connect.mcp.failedAria')}
          className="flex items-start gap-2 rounded-md border border-rose-300/60 bg-rose-50 p-3 text-rose-950 dark:border-rose-400/20 dark:bg-rose-950/40 dark:text-rose-100"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden />
          <div className="min-w-0 flex-1 space-y-2">
            <p className="text-sm font-medium">{t('connect.mcp.failed')}</p>
            <p className="text-xs [overflow-wrap:anywhere]">{failure?.message ?? result?.reason}</p>
            <p className="text-xs">{t('connect.mcp.failedHint')}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={connect.isPending || !valid}
              onClick={() => connect.mutate()}
            >
              <RefreshCw data-icon="inline-start" className={connect.isPending ? 'animate-spin' : ''} />{' '}
              {t('connect.mcp.retry')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

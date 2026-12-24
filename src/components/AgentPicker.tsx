import { Check, Copy } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { AgentIcon } from '#/components/AgentIcon'
import { Button } from '#/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Tip } from '#/components/ui/tooltip'
import { AGENTS } from '#/lib/agents'
import { AGENT_CLIENTS, type AgentClient } from '#/lib/constants'
import { shared } from '#/i18n'

/** One icon per agent CLI; only the picked one's setup shows. */
export function AgentPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: AgentClient
  onChange: (c: AgentClient) => void
  /** Held while an answer is pending, so the answer lands on the CLI that asked. */
  disabled?: boolean
}) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as AgentClient)}>
      <TabsList>
        {AGENT_CLIENTS.map((c) => (
          <Tip key={c} content={AGENTS[c].label}>
            {/* At 320 px (a small phone, or 400 % zoom) the three fit only with less room around them. */}
            <TabsTrigger
              value={c}
              aria-label={AGENTS[c].label}
              disabled={disabled}
              className="max-[339px]:gap-1 max-[339px]:px-1"
            >
              <AgentIcon client={c} /> {AGENTS[c].label}
            </TabsTrigger>
          </Tip>
        ))}
      </TabsList>
    </Tabs>
  )
}

export async function copyText(text: string, what = shared.t('connect.copied')) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(what)
    return true
  } catch {
    toast.error(shared.t('connect.browserNoCopy'))
    return false
  }
}

/** A command or config snippet with a copy button; `title` says what it is for, where the text around it does not. */
export function CopyBlock({
  text,
  heading,
  label,
  onCopy,
}: {
  text: string
  heading?: ReactNode
  label?: string
  /** What to copy instead of `text`, when it is not there yet (a line that carries a token minted on the
   *  first copy): the text, or null when it could not be had and nothing is copied. */
  onCopy?: () => Promise<string | null>
}) {
  const { t } = useTranslation()
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-end gap-2">
        {heading && <div className="mr-auto flex min-w-0 items-center gap-1.5 text-xs">{heading}</div>}
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={async () => {
            if (busy) return
            setBusy(true)
            try {
              const toCopy = onCopy ? await onCopy() : text
              if (toCopy === null) return
              if (await copyText(toCopy)) {
                setDone(true)
                setTimeout(() => setDone(false), 1500)
              }
            } finally {
              setBusy(false)
            }
          }}
        >
          {done ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}{' '}
          {label ?? t('connect.copy')}
        </Button>
      </div>
      <pre className="overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-relaxed whitespace-pre">
        {text}
      </pre>
    </div>
  )
}

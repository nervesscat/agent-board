import { CheckIcon, CopyIcon } from 'lucide-react'
import { type ComponentPropsWithoutRef, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Tip } from '#/components/ui/tooltip'
import { copyText } from '#/lib/copyText'
import { cn } from '#/lib/utils'

/**
 * A block of code in a text, with a button that copies it whole: a command an agent wrote is there to be run. The
 * button waits for the pointer or the focus on a desktop, and is always there on a touch screen, where picking lines
 * of code with a finger is the hardest.
 */
export function CodeBlock({ className, ...props }: ComponentPropsWithoutRef<'pre'>) {
  const { t } = useTranslation()
  const block = useRef<HTMLPreElement>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <div className="group/code relative">
      <pre ref={block} {...props} className={cn('pointer-coarse:pr-12', className)} />
      <Tip content={copied ? t('connect.copied') : t('connect.copy')}>
        {/* In the block's own colours, whatever the look, and solid: the end of a long line passes under it. Not a
            Button, which each look draws in its page's colours. */}
        <button
          type="button"
          aria-label={t('connect.copy')}
          onClick={async () => {
            // The line end after the last line is the block's, not the code's.
            if (await copyText((block.current?.textContent ?? '').replace(/\n$/, ''))) setCopied(true)
          }}
          className="absolute top-1 right-1 inline-flex size-8 items-center justify-center rounded-md border border-[color-mix(in_oklab,var(--tw-prose-pre-code)_30%,transparent)] bg-(--tw-prose-pre-bg) text-(--tw-prose-pre-code) outline-none transition-opacity motion-press hover:bg-[color-mix(in_oklab,var(--tw-prose-pre-bg),var(--tw-prose-pre-code)_20%)] focus-visible:ring-3 focus-visible:ring-ring/50 pointer-fine:size-7 pointer-fine:opacity-0 pointer-fine:group-hover/code:opacity-100 pointer-fine:focus-visible:opacity-100"
        >
          {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
        </button>
      </Tip>
    </div>
  )
}

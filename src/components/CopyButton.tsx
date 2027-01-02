import { Check, Copy } from 'lucide-react'
import { type ComponentProps, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { copyText } from '#/lib/copyText'

/** How long a copy button shows that it copied. */
const SHOWN_FOR = 1500

/** Whether a text was copied a moment ago, and what copies one: a refused copy says why, and shows no check. */
export function useCopied() {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), SHOWN_FOR)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async (text: string, what?: string) => {
    if (await copyText(text, what)) setCopied(true)
  }
  return { copied, copy }
}

/** The one icon button that copies a text: `label` names it, in its tooltip and for a screen reader. */
export function CopyButton({
  text,
  label,
  what,
  variant = 'ghost',
  size = 'icon-sm',
  ...props
}: Omit<ComponentProps<typeof Button>, 'children' | 'onClick'> & {
  text: string
  label: string
  /** What the answer names, where it is not plain "Copied". */
  what?: string
}) {
  const { t } = useTranslation()
  const { copied, copy } = useCopied()
  return (
    <Tip content={copied ? t('connect.copied') : label}>
      <Button
        type="button"
        variant={variant}
        size={size}
        aria-label={label}
        onClick={() => void copy(text, what)}
        {...props}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </Tip>
  )
}

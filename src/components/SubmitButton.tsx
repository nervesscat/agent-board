import type { ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from 'cn'

import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'

/** A field a form cannot go without: its label, and its element's id. */
export type Missing = { label: string; field: string }

/**
 * A form's submit button that looks off while a field it needs is empty. Its tooltip names what is missing, and a
 * press (or Enter in a field, which presses it) goes to the first of them: the browser's own bubble says it in the
 * browser's language and look, and a plain `disabled` button does not say it at all.
 */
export function SubmitButton({
  missing,
  className,
  ...props
}: ComponentProps<typeof Button> & { missing: (Missing | false)[] }) {
  const { t } = useTranslation()
  const needs = missing.filter((m) => m !== false)
  return (
    <Tip
      content={needs.length > 0 && t('common.fillFirst', { fields: needs.map((m) => m.label).join(', ') })}
    >
      <Button
        type="submit"
        aria-disabled={needs.length > 0 || undefined}
        className={cn(needs.length > 0 && 'opacity-50', className as string)}
        onClick={(e) => {
          if (!needs.length) return
          e.preventDefault()
          document.getElementById(needs[0]!.field)?.focus()
        }}
        {...props}
      />
    </Tip>
  )
}

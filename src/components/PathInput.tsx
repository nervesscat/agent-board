import { type ComponentProps, useLayoutEffect, useRef } from 'react'

import { Input } from '#/components/ui/input'
import { CODE_FIELD } from '#/lib/codeField'
import { cn } from '#/lib/utils'

/**
 * A field that holds a path. One that is wider than the field shows its end while nobody types in it: the end names
 * the folder, and every path on a machine starts alike. Paths cut on the pages keep their end too (`CutPath`). No
 * ellipsis: the browser counts it from the start, and would leave only the cut of a field that shows its end.
 */
export function PathInput({
  className,
  value,
  onBlur,
  ...props
}: ComponentProps<'input'> & { value: string }) {
  const field = useRef<HTMLInputElement>(null)
  const showEnd = () => {
    const el = field.current
    if (el && el !== document.activeElement) el.scrollLeft = el.scrollWidth
  }
  useLayoutEffect(showEnd, [value])
  return (
    <Input
      ref={field}
      value={value}
      onBlur={(e) => {
        onBlur?.(e)
        // The browser goes back to the start as the field is left: after that.
        requestAnimationFrame(showEnd)
      }}
      className={cn('min-w-0 font-mono not-placeholder-shown:text-clip', className)}
      {...CODE_FIELD}
      {...props}
    />
  )
}

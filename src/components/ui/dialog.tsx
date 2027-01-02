'use client'

import * as React from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { cn } from 'cn'

import { Button } from '#/components/ui/button.tsx'
import { Tip, useFocusPastTips } from '#/components/ui/tooltip'
import { XIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useRootWindow } from '#/lib/windows'

function Dialog({
  inAddress,
  ...props
}: DialogPrimitive.Root.Props & {
  /** The page's address says it is open: the browser's Back closes it by itself (src/lib/windows.ts). */
  inAddress?: boolean
}) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} {...useRootWindow({ ...props, inAddress })} />
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({ className, ...props }: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        'fixed inset-0 isolate z-50 bg-[color-mix(in_srgb,var(--backdrop)_var(--backdrop-strength),transparent)] motion-backdrop supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
        className,
      )}
      {...props}
    />
  )
}

/** What had the focus as the window was first drawn: read before a field of it takes the focus (`autoFocus`). */
function Opener({ opener }: { opener: React.RefObject<Element | null> }) {
  const [before] = React.useState(() => (typeof document === 'undefined' ? null : document.activeElement))
  React.useEffect(() => {
    opener.current = before
  }, [opener, before])
  return null
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ref,
  initialFocus,
  finalFocus,
  ...props
}: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
}) {
  const { t } = useTranslation()
  const focus = useFocusPastTips(ref, initialFocus)
  const opener = React.useRef<Element | null>(null)
  // base-ui looks at what has the focus once the window is there: with a field that took it (`autoFocus`) that is the
  // field, which goes with the window, and the keyboard was left nowhere.
  const back = React.useCallback(() => {
    const active = document.activeElement
    // The person, or the page, is somewhere else by now.
    if (active && active !== document.body && !active.closest('[data-closed]')) return false
    return opener.current instanceof HTMLElement &&
      opener.current !== document.body &&
      opener.current.isConnected
      ? opener.current
      : true
  }, [])
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Popup
        data-slot="dialog-content"
        ref={focus.ref}
        initialFocus={focus.initialFocus}
        finalFocus={finalFocus ?? back}
        className={cn(
          // What is pinned over a text in it (`pinned-surface`) has the window's colour.
          '[--surface:var(--popover)]',
          'fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 motion-dialog outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95',
          className,
        )}
        {...props}
      >
        <Opener opener={opener} />
        {children}
        {showCloseButton && (
          <Tip content={t('common.close')} hoverOnly>
            <DialogPrimitive.Close
              data-slot="dialog-close"
              render={<Button variant="ghost" className="absolute top-2 right-2" size="icon-sm" />}
            >
              <XIcon />
              <span className="sr-only">{t('common.close')}</span>
            </DialogPrimitive.Close>
          </Tip>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="dialog-header" className={cn('flex flex-col gap-2', className)} {...props} />
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean
}) {
  const { t } = useTranslation()
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        '-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end',
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          {t('common.close')}
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-base leading-none font-medium wrap-anywhere', className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        'text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground',
        className,
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}

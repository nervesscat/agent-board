'use client'

import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from 'lucide-react'

import { useSeveralUndos } from '#/lib/undoable'

const Toaster = ({ ...props }: ToasterProps) => {
  const severalUndos = useSeveralUndos()
  return (
    <Sonner
      theme="system"
      expand={severalUndos}
      className="toaster group"
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          // The toaster's own stylesheet names the system's fonts: a toast is set in the page's, whatever the look.
          fontFamily: 'inherit',
          '--normal-bg': 'var(--popover)',
          '--normal-text': 'var(--popover-foreground)',
          '--normal-border': 'var(--border)',
          '--border-radius': 'var(--radius)',
        } as React.CSSProperties
      }
      toastOptions={{
        classNames: {
          toast: 'cn-toast',
          // The toaster takes its greys from the system's light or dark, which is not always the board's.
          description: 'text-muted-foreground!', // i18n-ignore: a class
        },
      }}
      {...props}
    />
  )
}

export { Toaster }

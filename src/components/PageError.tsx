import { type ErrorComponentProps, Link, useLocation } from '@tanstack/react-router'
import { RotateCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { CopyBlock } from '#/components/AgentPicker'
import { Button, buttonVariants } from '#/components/ui/button'

/** Where it happened, what, and the way there: one browser's stack starts with the message, another's has none. */
function detailsOf(error: unknown, href: string) {
  if (!(error instanceof Error)) return [href, String(error)].join('\n')
  const said = `${error.name}: ${error.message}`
  const stack = error.stack ?? ''
  return [href, stack.includes(error.message) ? stack : `${said}\n${stack}`].join('\n').trim()
}

/**
 * What stands in place of a page that broke while it was drawn. The router catches the error where that page is, so
 * the top bar and the menu around it keep working: it says so, offers the page again and the way out, and keeps
 * what broke for whoever can repair it. `alone`: it was the top bar itself, so nothing around it is left to vouch for.
 */
export function PageError({ error, alone = false }: ErrorComponentProps & { alone?: boolean }) {
  const { t } = useTranslation()
  const href = useLocation({ select: (l) => l.href })
  return (
    <div role="alert" className="max-w-2xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('pageError.title')}</h1>
        <p className="text-sm text-muted-foreground">
          {!alone && `${t('pageError.rest')} `}
          {t('pageError.text')}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {/* Loaded afresh, not drawn again: an old tab after an update needs the new page. */}
        <Button onClick={() => window.location.reload()}>
          <RotateCw data-icon="inline-start" /> {t('pageError.reload')}
        </Button>
        <Link to="/" className={buttonVariants({ variant: 'outline' })}>
          {t('shell.home')}
        </Link>
      </div>
      <details className="text-sm">
        <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
          {t('pageError.details')}
        </summary>
        <CopyBlock text={detailsOf(error, href)} />
      </details>
    </div>
  )
}

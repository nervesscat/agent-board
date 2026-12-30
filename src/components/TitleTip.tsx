import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { TitleCount } from '#/components/ui/badge'
import { cn } from '#/lib/utils'

/** How the title of a section is drawn on the pages made of sections: both tabs of Settings, and Connect an agent. */
export const SECTION_TITLE = 'text-base font-semibold'

/**
 * A heading with what it stands for behind one icon beside it, instead of a paragraph under it. The icon is outside the
 * heading, so the heading is named by its own words alone.
 */
export function TitleTip({
  as: Heading = 'h2',
  heading,
  count,
  about,
  className,
}: {
  as?: 'h1' | 'h2' | 'h3'
  heading: string
  /** How many there are under it, after the title and quieter. */
  count?: ReactNode
  /** The text behind the icon: a string, or a node when it holds emphasis or an icon (a `<Trans>`). */
  about: ReactNode
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Heading className={cn('min-w-0', count !== undefined && 'mr-1 flex items-center gap-2', className)}>
        {heading}
        {count !== undefined && <TitleCount>{count}</TitleCount>}
      </Heading>
      <InfoTip label={t('infoTip.about', { name: heading })} text={about} />
    </div>
  )
}

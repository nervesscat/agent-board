import { useTranslation } from 'react-i18next'

/** Beside a form's Save: that there is something to save, read out as it comes. Nothing while there is not. */
export function SaveState({ dirty, className = '' }: { dirty: boolean; className?: string }) {
  const { t } = useTranslation()
  return (
    <span className={`text-xs text-muted-foreground ${className}`} aria-live="polite">
      {dirty && t('projectSettings.unsaved')}
    </span>
  )
}

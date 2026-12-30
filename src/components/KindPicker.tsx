import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { Checkbox } from '#/components/ui/checkbox'
import { KINDS, type Kind, principalOf, toggleKind } from '#/lib/kinds'

/**
 * The kinds a project is for, one or more, as checkboxes. Software is the git side of the board. With `onPrincipalChange`
 * the principal kind (the lead, one of the kinds checked) is picked as well, once there are two to pick from: a single
 * kind leads by itself. It is the first kind checked while the one named is not among them. Every kind can be taken
 * off, in any order; it says that one is needed while none is left, and the form around it does not save none.
 */
export function KindPicker({
  value,
  onChange,
  name = 'kinds',
  principal = null,
  onPrincipalChange,
  titled = false,
}: {
  value: readonly Kind[]
  onChange: (kinds: Kind[]) => void
  name?: string
  principal?: Kind | null
  onPrincipalChange?: (kind: Kind) => void
  /** Under a title of its own that says what it is for: the legend is only read out. */
  titled?: boolean
}) {
  const { t } = useTranslation()
  const lead = principalOf(value, principal)
  const legendId = useId()
  return (
    <fieldset aria-labelledby={legendId} className="space-y-2">
      <legend className={titled ? 'sr-only' : 'text-sm font-medium'}>
        <span className="inline-flex items-center gap-1.5">
          <span id={legendId}>{t('kinds.legend')}</span>
          {!titled && (
            <InfoTip label={t('infoTip.about', { name: t('kinds.legend') })} text={t('kinds.hint')} />
          )}
        </span>
      </legend>
      <div className="flex flex-wrap gap-2">
        {KINDS.map((kind) => (
          <label
            key={kind}
            className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent"
          >
            <Checkbox
              name={name}
              value={kind}
              checked={value.includes(kind)}
              onCheckedChange={() => onChange(toggleKind(value, kind))}
            />
            {t(`kinds.label.${kind}`)}
          </label>
        ))}
      </div>
      <p role="status" className="text-xs text-destructive empty:hidden">
        {value.length === 0 && t('kinds.pickOne')}
      </p>
      {onPrincipalChange && value.length > 1 && (
        <div role="radiogroup" aria-label={t('kinds.principal.legend')} className="space-y-2 pt-2">
          <div className="flex items-center gap-1.5">
            <p className="text-sm font-medium">{t('kinds.principal.legend')}</p>
            <InfoTip
              label={t('infoTip.about', { name: t('kinds.principal.legend') })}
              text={t('kinds.principal.hint')}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {KINDS.filter((kind) => value.includes(kind)).map((kind) => (
              <label
                key={kind}
                className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent"
              >
                <input
                  type="radio"
                  name={`${name}-principal`}
                  value={kind}
                  checked={lead === kind}
                  onChange={() => onPrincipalChange(kind)}
                  className="size-4 accent-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                />
                {t(`kinds.label.${kind}`)}
              </label>
            ))}
          </div>
        </div>
      )}
    </fieldset>
  )
}

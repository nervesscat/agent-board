import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxScroller,
  ComboboxTrigger,
  ComboboxValue,
} from '#/components/ui/combobox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'

/** How many choices a plain list may have: more of them get a search. */
const PLAIN = 7
/** The choices drawn at once; the next ones follow as the end of the list comes into view. */
const PAGE = 50

/** One choice: its value, its name (what the search reads), and how it is drawn when that is more than its name. */
export interface Choice {
  value: string
  label: string
  node?: ReactNode
}

/** One of these, as a form's field: a plain list, with a search past seven, so a list that grows stays usable. */
export function SearchSelect({
  id,
  choices,
  value,
  onChange,
  placeholder,
  disabled,
  className = '',
  label,
  search,
  noMatch,
}: {
  id?: string
  choices: readonly Choice[]
  /** The one chosen; null when the field only adds and keeps none. */
  value: string | null
  onChange: (value: string) => void
  placeholder?: ReactNode
  disabled?: boolean
  /** Of the field and of its choices, such as the font of a branch. */
  className?: string
  /** What the open list is of, for a screen reader. */
  label: string
  /** The search field's words. */
  search: string
  noMatch?: string
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [drawn, setDrawn] = useState(PAGE)
  if (choices.length <= PLAIN)
    return (
      <Select
        value={value}
        onValueChange={(v) => v && onChange(v)}
        items={choices.map((c) => ({ value: c.value, label: c.label }))}
        disabled={disabled}
      >
        <SelectTrigger id={id} className={`w-full ${className}`}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {choices.map((c) => (
            <SelectItem key={c.value} value={c.value} className={className}>
              <span className="truncate">{c.node ?? c.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  const needle = query.trim().toLowerCase()
  const found = choices.filter((c) => c.label.toLowerCase().includes(needle))
  const values = found.map((c) => c.value)
  return (
    <Combobox<string>
      value={value}
      onValueChange={(v) => v && onChange(v)}
      items={values}
      filteredItems={values}
      inputValue={query}
      onInputValueChange={(q) => {
        setQuery(q)
        setDrawn(PAGE)
      }}
      onOpenChangeComplete={(open) => {
        if (open) return
        setQuery('')
        setDrawn(PAGE)
      }}
      itemToStringLabel={(v) => choices.find((c) => c.value === v)?.label ?? v}
      disabled={disabled}
    >
      <ComboboxTrigger id={id} className={`w-full ${className}`}>
        <ComboboxValue placeholder={placeholder} />
      </ComboboxTrigger>
      <ComboboxContent aria-label={label}>
        <ComboboxInput placeholder={search} aria-label={search} />
        <ComboboxScroller
          onScroll={(e) => {
            const { scrollTop, clientHeight, scrollHeight } = e.currentTarget
            if (drawn < found.length && scrollTop + clientHeight * 2 > scrollHeight) setDrawn(drawn + PAGE)
          }}
        >
          <ComboboxList>
            {found.slice(0, drawn).map((c) => (
              <ComboboxItem key={c.value} value={c.value} className={className}>
                {c.node ?? c.label}
              </ComboboxItem>
            ))}
          </ComboboxList>
          {!found.length && (
            <p className="px-1.5 py-1 text-sm text-muted-foreground">
              {noMatch ?? t('roadmap.filters.noOptions')}
            </p>
          )}
        </ComboboxScroller>
      </ComboboxContent>
    </Combobox>
  )
}

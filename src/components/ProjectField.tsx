import { useState } from 'react'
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

/** One of these projects, as a form's field: a plain list, with a search past seven. */
export function ProjectField({
  id,
  projects,
  value,
  onChange,
}: {
  id: string
  projects: { id: number; name: string }[]
  value: string
  onChange: (id: string) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const nameOf = (v: string) => projects.find((p) => String(p.id) === v)?.name ?? ''
  if (projects.length <= 7)
    return (
      <Select
        value={value}
        onValueChange={(v) => v && onChange(v)}
        items={projects.map((p) => ({ value: String(p.id), label: p.name }))}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {projects.map((p) => (
            <SelectItem key={p.id} value={String(p.id)}>
              <span className="truncate">{p.name}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  const needle = query.trim().toLowerCase()
  const found = projects.filter((p) => p.name.toLowerCase().includes(needle)).map((p) => String(p.id))
  return (
    <Combobox<string>
      value={value}
      onValueChange={(v) => v && onChange(v)}
      items={found}
      filteredItems={found}
      inputValue={query}
      onInputValueChange={setQuery}
      onOpenChangeComplete={(open) => !open && setQuery('')}
      itemToStringLabel={nameOf}
    >
      <ComboboxTrigger id={id} className="w-full">
        <ComboboxValue />
      </ComboboxTrigger>
      <ComboboxContent aria-label={t('projectSwitcher.projects')}>
        <ComboboxInput placeholder={t('projectSwitcher.search')} aria-label={t('projectSwitcher.search')} />
        <ComboboxScroller>
          <ComboboxList>
            {found.map((v) => (
              <ComboboxItem key={v} value={v}>
                <span className="truncate">{nameOf(v)}</span>
              </ComboboxItem>
            ))}
          </ComboboxList>
          {!found.length && (
            <p className="px-1.5 py-1 text-sm text-muted-foreground">{t('projectSwitcher.noMatch')}</p>
          )}
        </ComboboxScroller>
      </ComboboxContent>
    </Combobox>
  )
}

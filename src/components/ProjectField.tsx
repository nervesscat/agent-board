import { useTranslation } from 'react-i18next'

import { SearchSelect } from '#/components/SearchSelect'

/** One of these projects, as a form's field. */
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
  return (
    <SearchSelect
      id={id}
      choices={projects.map((p) => ({ value: String(p.id), label: p.name }))}
      value={value}
      onChange={onChange}
      label={t('projectSwitcher.projects')}
      search={t('projectSwitcher.search')}
      noMatch={t('projectSwitcher.noMatch')}
    />
  )
}

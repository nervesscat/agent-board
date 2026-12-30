import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { isWorkflowPreset } from '#/lib/workflow'

/** A workflow the project lists: offered when its kinds offer it (or it is the project's own), else not. */
export interface TagWorkflow {
  id: string
  label: string
  offered: boolean
}

/**
 * The workflow a tag's row names, or null when the project does not offer it (a preset its kinds no longer offer, or a
 * workflow that is gone): a tag whose workflow is not offered follows the project's, as a ticket's pick does, so the row
 * says it is not one of the project's workflows.
 */
export function offeredTagWorkflow(id: string, presets: readonly TagWorkflow[]): TagWorkflow | null {
  const found = presets.find((p) => p.id === id)
  return found?.offered ? found : null
}

/**
 * The project's tag map, read only: each tag to the workflow a ticket with that tag, and no workflow of its
 * own, follows. Agents set it (the set_workflow_tags tool); the Workflow page shows what is set, and says how
 * to set it when nothing is.
 */
export function TagMap({
  tags,
  presets,
}: {
  tags: Readonly<Record<string, string>>
  presets: readonly TagWorkflow[]
}) {
  const { t } = useTranslation()
  const rows = Object.entries(tags)
  return (
    <section aria-label={t('workflowTags.title')} className="space-y-2">
      <div className="flex items-center gap-1">
        <h2 className="text-sm font-medium">{t('workflowTags.title')}</h2>
        <InfoTip
          label={t('infoTip.about', { name: t('workflowTags.title') })}
          text={t('workflowTags.about')}
          className="-my-1"
        />
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-tag-map-empty>
          {t('workflowTags.empty')}
        </p>
      ) : (
        <table className="w-full max-w-md text-sm" data-tag-map>
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="py-1 pr-3 font-medium">{t('workflowTags.tag')}</th>
              <th className="py-1 font-medium">{t('workflowTags.workflow')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([tag, id]) => {
              const offered = offeredTagWorkflow(id, presets)
              return (
                <tr key={tag} data-tag-row={tag} className="border-b last:border-0">
                  <td className="py-1 pr-3 wrap-anywhere">{tag}</td>
                  <td className="py-1 wrap-anywhere">
                    {!offered
                      ? t('workflowTags.notOne')
                      : isWorkflowPreset(id)
                        ? t(`workflowPresets.${id}.label`)
                        : offered.label}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}

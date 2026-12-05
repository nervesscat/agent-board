import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { Tip } from '#/components/ui/tooltip'
import { get, type WorkflowOverview } from '#/lib/api'
import { DEFAULT_WORKFLOW_PRESET, isWorkflowPreset, type WorkflowPresetId } from '#/lib/workflow'

/** The value that follows the project's workflow: a ticket that names no workflow of its own. */
const PROJECT = 'project'
/** The value of a ticket whose workflow was deleted: it stands for the project's again. */
const DELETED = 'deleted'

/**
 * The choices a project's overview offers, in its order: the presets its kinds offer, then its own workflows. None
 * until the overview has loaded (or when it fails), so a preset is never offered before the project's kinds are known.
 */
export function workflowChoices(
  overview: WorkflowOverview | undefined,
  nameOf: (id: string, label: string, custom: boolean) => string,
) {
  return overview
    ? overview.presets.map((p) => {
        const custom = p.custom !== null
        return {
          id: p.id,
          label: nameOf(p.id, p.label, custom),
          custom,
          pickable: p.pickable,
          offered: p.offered,
        }
      })
    : []
}

/** What a ticket's pick reads as: the project's (null), its own workflow, a preset the project no longer offers, or deleted. */
export type PickOf =
  | { kind: 'project' }
  | { kind: 'own'; label: string }
  | { kind: 'notOffered'; label: string }
  | { kind: 'deleted' }

/**
 * What a ticket's own pick reads as. A preset the project no longer offers (its kinds changed) is not deleted: it is
 * not offered. Until the list loads a name is not known to be gone.
 */
export function pickOfValue(
  value: string | null,
  choices: ReturnType<typeof workflowChoices>,
  loaded: boolean,
  presetLabel: (id: WorkflowPresetId) => string,
): PickOf {
  if (value === null) return { kind: 'project' }
  const label = choices.find((c) => c.id === value && c.offered)?.label ?? null
  if (label !== null) return { kind: 'own', label }
  if (!loaded) return { kind: 'own', label: value }
  return isWorkflowPreset(value) ? { kind: 'notOffered', label: presetLabel(value) } : { kind: 'deleted' }
}

/**
 * The choices the picker lists: the pickable workflows the project offers, and the ticket's current pick. A stored
 * workflow the project no longer offers (a kind it lost) is not a choice, only the pick a ticket already has.
 */
export function pickerChoices(choices: ReturnType<typeof workflowChoices>, value: string | null) {
  return choices.filter((c) => (c.pickable && c.offered) || c.id === value)
}

/**
 * The name of the workflow a project follows, read from its overview: null until the overview has loaded, so a
 * preset the project does not follow is never named for it.
 */
export function followedName(
  overview: WorkflowOverview | undefined,
  choices: ReturnType<typeof workflowChoices>,
): string | null {
  if (!overview) return null
  return choices.find((c) => c.id === overview.active)?.label ?? overview.active
}

/**
 * The workflows a project offers, as the Workflow page's overview lists them (the same query, so a change on
 * the page shows here): the presets its kinds offer, then the project's own. Until the overview loads the picker
 * offers none, and it names no workflow the project follows.
 */
export function useWorkflowChoices(projectId?: number | string, projectPreset?: string) {
  const { t } = useTranslation()
  const { data } = useQuery({
    queryKey: ['workflow', String(projectId)],
    queryFn: () => get<WorkflowOverview>(`/api/projects/${projectId}/workflow`),
    enabled: projectId !== undefined,
  })
  // A preset's name is translated; a project's own workflow is named by the human.
  const choices = workflowChoices(data, (id, label, custom) =>
    custom || !isWorkflowPreset(id) ? label : t(`workflowPresets.${id}.label`),
  )
  const active = data?.active ?? projectPreset ?? DEFAULT_WORKFLOW_PRESET
  const labelOf = (id: string) => choices.find((c) => c.id === id)?.label ?? null
  return {
    choices,
    /** The workflow the project follows, and its name. */
    active,
    activeLabel: labelOf(active) ?? active,
    /** The name of the workflow the project follows, or null until the overview says which it is. */
    activeName: followedName(data, choices),
    labelOf,
    /** A ticket's own pick: its workflow's name, `notOffered` for a preset the project no longer offers, or `deleted`. */
    pickOf: (value: string | null): PickOf =>
      pickOfValue(value, choices, data !== undefined, (id) => t(`workflowPresets.${id}.label`)),
  }
}

/**
 * A ticket's workflow, picked: the project's own first (named with the workflow it is now), then the presets
 * a ticket can pick and the project's own workflows. A preset that is not pickable (Content) is offered only
 * as the ticket's current pick. `value` is the ticket's own workflow, null when it follows the project's (or
 * when the one it named was deleted, which shows as such); `onChange` gets the same. Give `projectId` for the
 * project's workflows, or `projectPreset` alone for the presets.
 */
export function WorkflowSelect<W extends string = string>({
  id,
  projectId,
  projectPreset,
  value,
  onChange,
  size = 'sm',
  className,
}: {
  id?: string
  projectId?: number | string
  /** The project's active preset, which a ticket with none follows. */
  projectPreset?: string
  value: W | null
  onChange: (workflow: W | null) => void
  size?: 'sm' | 'default'
  className?: string
}) {
  const { t } = useTranslation()
  const { choices, activeName, pickOf } = useWorkflowChoices(projectId, projectPreset)
  const pick = pickOf(value)
  const items: Record<string, string> = {
    // Until the overview loads the project's workflow is not known, so the label names none.
    [PROJECT]:
      activeName === null
        ? t('workflowSelect.projectUnnamed')
        : t('workflowSelect.project', { label: activeName }),
    ...Object.fromEntries(pickerChoices(choices, value).map((c) => [c.id, c.label])),
    // A workflow that was deleted stays in the list so the ticket's pick can be read, and shows what it does now.
    ...(pick.kind === 'deleted' ? { [DELETED]: t('workflowSelect.deleted') } : {}),
    // A preset the project no longer offers stays as the ticket's pick, so it can be read.
    ...(pick.kind === 'notOffered' ? { [value as string]: pick.label } : {}),
  }
  const current = value === null ? PROJECT : pick.kind === 'deleted' ? DELETED : value
  return (
    <Select
      value={current}
      onValueChange={(v) => v && v !== DELETED && onChange(v === PROJECT ? null : (v as W))}
      items={items}
    >
      <Tip content={t('workflowSelect.hint')}>
        <SelectTrigger id={id} size={size} className={className}>
          <SelectValue />
        </SelectTrigger>
      </Tip>
      <SelectContent className="min-w-56">
        {Object.entries(items).map(([key, label]) => (
          <SelectItem key={key} value={key} disabled={key === DELETED}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

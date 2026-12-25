import { Check, Pencil } from 'lucide-react'
import type { ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { Chip } from '#/components/WorkflowChips'
import { Markdown } from '#/components/Markdown'
import { Tabs, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { Tip } from '#/components/ui/tooltip'
import { COMPLEXITIES, type Complexity } from '#/lib/constants'
import type { WorkflowOverview } from '#/lib/api'
import { isWorkflowPreset } from '#/lib/workflow'
import { cn } from '#/lib/utils'

type Preset = WorkflowOverview['presets'][number]

/**
 * A preset's line on its card: a custom one says which preset it was copied from, a built-in one how it differs from
 * the others, in the locale (its steps are in the graph), and any other description is markdown shown compactly.
 */
export function presetLine(p: Pick<Preset, 'id' | 'kind' | 'description' | 'custom'>, t: TFunction): string {
  if (p.custom) return t('workflowPresets.customOf', { preset: t(`workflowPresets.${p.custom.base}.label`) })
  if (!isWorkflowPreset(p.id)) return p.description
  return p.kind === 'software' || p.id === 'content'
    ? t(`workflowPresets.${p.id}.description`)
    : t(`workflowPresets.noCode.${p.id}`)
}

/**
 * The presets, the four built-in ones lightest to heaviest and then Content, then the project's own workflows, as a row of cards: its name, a line
 * on what it is (a custom one says which preset it was copied from), whether it is the project's Active one and
 * whether the human Tweaked it. How many steps and review rounds it has is in its tooltip, and over its graph. Picking
 * one shows its graph; it does not make it active. `extra` (the "New workflow" button) sits under the cards.
 */
export function PresetSwitcher({
  presets,
  active,
  viewed,
  onView,
  extra,
}: {
  presets: readonly Preset[]
  active: string
  viewed: string
  onView: (preset: string) => void
  extra?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2">
      <div
        role="group"
        aria-label={t('workflowPresets.group')}
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
      >
        {presets.map((p) => {
          const stats = p.order.includes('review')
            ? t('workflowPresets.stats', {
                count: p.steps.length,
                // Each count with the level it is for, never parted from it: four bare numbers say nothing.
                rounds: COMPLEXITIES.map(
                  (level) => `${t(`workflowView.complexity.${level}`)}\u00a0${p.rounds[level]}`,
                ).join(t('workflowView.separator')),
              })
            : t('workflowPresets.noReview')
          return (
            <Tip key={p.id} content={stats}>
              <button
                type="button"
                aria-pressed={p.id === viewed}
                data-preset={p.id}
                onClick={() => onView(p.id)}
                className={cn(
                  'flex min-w-0 flex-col items-start gap-1.5 rounded-lg border bg-card p-3 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50',
                  p.id === viewed && 'border-primary bg-primary/5 ring-1 ring-primary',
                )}
              >
                <span className="flex w-full flex-wrap items-center gap-1.5">
                  <span className="min-w-0 text-sm font-semibold wrap-anywhere">
                    {p.custom || !isWorkflowPreset(p.id) ? p.label : t(`workflowPresets.${p.id}.label`)}
                  </span>
                  {p.custom && <Chip tone="agent">{t('workflowPresets.custom')}</Chip>}
                  {p.id === active && (
                    <Chip tone="edited" icon={<Check aria-hidden />}>
                      {t('workflowPresets.active')}
                    </Chip>
                  )}
                  {p.tweaked && (
                    <Chip tone="lock" icon={<Pencil aria-hidden />}>
                      {t('workflowPresets.tweaked')}
                    </Chip>
                  )}
                </span>
                <span className="text-xs wrap-anywhere text-muted-foreground">
                  <Markdown inline links="text">
                    {presetLine(p, t)}
                  </Markdown>
                </span>
              </button>
            </Tip>
          )
        })}
        {extra}
      </div>
    </div>
  )
}

/** Low, Mid, High and Max: the complexity the graph is drawn for (its rounds, and the steps a low ticket skips). */
export function ComplexityPicker({
  value,
  onChange,
}: {
  value: Complexity
  onChange: (level: Complexity) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      <span aria-hidden className="text-xs text-muted-foreground">
        {t('workflowPresets.complexity')}
      </span>
      <Tabs value={value} onValueChange={(v) => onChange(v as Complexity)}>
        <TabsList
          aria-label={t('workflowPresets.complexity')}
          className="max-[359px]:flex-wrap max-[359px]:group-data-horizontal/tabs:h-auto"
        >
          {COMPLEXITIES.map((level) => (
            <TabsTrigger key={level} value={level} className="px-3">
              {t(`complexity.label.${level}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    </div>
  )
}

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { type StageLike, stageOf } from '#/lib/stages'

/**
 * Picks one of the project's stages; `value` and `onChange` are stage keys. Small by default (a ticket's
 * header); `id`, `size` and `className` fit it into a form. `label` names it where no label beside it does.
 */
export function StatusSelect({
  stages,
  value,
  onChange,
  id,
  size = 'sm',
  className,
  label,
}: {
  stages: StageLike[]
  value: string
  onChange: (key: string) => void
  id?: string
  size?: 'sm' | 'default'
  className?: string
  label?: string
}) {
  // A ticket left in a stage that was since removed still shows what it has.
  const all = stages.some((s) => s.key === value) ? stages : [...stages, stageOf(stages, value)]
  const items = Object.fromEntries(all.map((s) => [s.key, s.name]))
  return (
    <Select value={value} onValueChange={(v) => v && onChange(v)} items={items}>
      <SelectTrigger id={id} size={size} className={className} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      {/* Under the button, all the stages in sight: laid over it, a late stage would push the first ones out of the
          top of the window, where the ticket's bar stays. */}
      <SelectContent alignItemWithTrigger={false} align="start">
        {all.map((s) => (
          <SelectItem key={s.key} value={s.key}>
            {s.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

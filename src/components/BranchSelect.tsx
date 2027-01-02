import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ControlSkeleton } from '#/components/ControlSkeleton'
import { SearchSelect } from '#/components/SearchSelect'
import { Input } from '#/components/ui/input'
import { Select, SelectTrigger, SelectValue } from '#/components/ui/select'
import { CODE_FIELD } from '#/lib/codeField'
import { get } from '#/lib/api'
import { useDebounced } from '#/lib/useDebounced'

const NONE = '__none__'

interface Props {
  value: string
  onChange: (branch: string) => void
  /** Either a repo id (branches of a registered repo) or a raw checkout path (new-repo dialog). */
  repoId?: string | number | null
  repoPath?: string
  id?: string
  /** Allow "no branch" as a choice (ticket branches); base branches never are. */
  optional?: boolean
  className?: string
}

/** The local branches of a checkout as a dropdown, with a search once they are many; a disabled one while they load, a plain text box when there are none. */
export function BranchSelect({ value, onChange, repoId, repoPath, id, optional, className = '' }: Props) {
  const { t } = useTranslation()
  // A path is typed letter by letter: asked for each, the field would turn into a list and back at every key.
  const path = useDebounced(repoPath, 300)
  const source = repoId
    ? `/api/repos/${repoId}/branches`
    : path
      ? `/api/branches?path=${encodeURIComponent(path)}`
      : null
  const { data: branches, isPending } = useQuery({
    queryKey: ['branches', source],
    queryFn: () => get<string[]>(source!),
    enabled: Boolean(source),
    staleTime: 30_000,
    retry: false,
  })
  // The same kind of control while the branches load as after, showing the branch it holds now.
  if (source && isPending) {
    return (
      <Select value={value || null} items={value ? { [value]: value } : {}} disabled>
        <SelectTrigger id={id} className={`w-full font-mono ${className}`}>
          <SelectValue>
            {value ? (
              <span className="truncate">{value}</span>
            ) : (
              <ControlSkeleton label={t('loading.branches')} />
            )}
          </SelectValue>
        </SelectTrigger>
      </Select>
    )
  }
  if (!branches?.length) {
    return (
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`font-mono ${className}`}
        {...CODE_FIELD}
        placeholder="main" // i18n-ignore: a branch name
      />
    )
  }
  // A branch the checkout does not have yet (an agent's plan) still shows, so the value is never silently dropped.
  const options = value && !branches.includes(value) ? [value, ...branches] : branches
  return (
    <SearchSelect
      id={id}
      choices={[
        ...(optional ? [{ value: NONE, label: t('pickers.noBranchYet') }] : []),
        ...options.map((b) => ({ value: b, label: b })),
      ]}
      value={value || (optional ? NONE : null)}
      onChange={(v) => onChange(v === NONE ? '' : v)}
      // "None yet" is words, not a branch.
      className={`${value ? 'font-mono' : ''} ${className}`}
      label={t('pickers.searchBranches')}
      search={t('pickers.searchBranches')}
    />
  )
}

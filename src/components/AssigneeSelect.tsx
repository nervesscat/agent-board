import { useQuery } from '@tanstack/react-query'
import { Bot, Lock, User } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useWho } from '#/components/Actor'
import { AgentAvatar } from '#/components/AgentAvatar'
import { ControlSkeleton } from '#/components/ControlSkeleton'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { type ActorRow, get } from '#/lib/api'
import { useProjectAgents } from '#/lib/project'

const NONE = '__none__'

/**
 * Who a ticket goes to. One of the project's agents reserves it for that agent; a connected agent (an
 * agent token, or a sub-identity of one) or nobody leaves it shared, for any agent to pick up or take
 * over. A connected agent has the icon of one, as `Actor` gives it.
 */
export function AssigneeSelect({
  id,
  value,
  onChange,
}: {
  id?: string
  value: string
  onChange: (name: string) => void
}) {
  const { t } = useTranslation()
  const agents = useProjectAgents()
  const { data: actors = [], isPending } = useQuery({
    queryKey: ['actors'],
    queryFn: () => get<ActorRow[]>('/api/actors'),
    staleTime: 5 * 60_000,
  })
  const isAgent = (n: string) => agents.some((a) => a.name.toLowerCase() === n.toLowerCase())
  const connected = actors.filter((a) => a.kind === 'agent' && !isAgent(a.name)).map((a) => a.name)
  // Whatever it holds now stays pickable, even a name the board no longer knows.
  if (value && !isAgent(value) && !connected.includes(value)) connected.push(value)
  const items: Record<string, string> = {
    [NONE]: t('pickers.unassigned'),
    ...Object.fromEntries(agents.map((a) => [a.name, t('pickers.reserved', { name: a.name })])),
    ...Object.fromEntries(connected.map((n) => [n, n])),
  }
  const reserved = agents.find((a) => a.name.toLowerCase() === value.toLowerCase())
  const current = reserved?.name ?? value
  const isConnected = (v: string) => v !== NONE && !isAgent(v)
  // A ticket can be held by a person's name too: the icon says which it is.
  const who = useWho()
  const icon = (name: string) => {
    const Icon = who(name).kind === 'human' ? User : Bot
    return <Icon className="size-4 shrink-0 text-muted-foreground" />
  }
  return (
    <Select
      value={current || NONE}
      onValueChange={(v) => onChange(!v || v === NONE ? '' : v)}
      items={items}
      disabled={isPending}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue>
          {(v: string) =>
            // Until the actors are known "Unassigned" would be a guess: the stored name, or a skeleton.
            isPending ? (
              current ? (
                <span className="truncate">{current}</span>
              ) : (
                <ControlSkeleton label={t('loading.agents')} />
              )
            ) : isConnected(v) ? (
              <span className="flex min-w-0 items-center gap-1.5">
                {icon(v)}
                <span className="truncate">{v}</span>
              </span>
            ) : v === reserved?.name ? (
              <span className="flex min-w-0 items-center gap-1.5">
                <AgentAvatar agent={reserved} />
                <span className="truncate">{items[v]}</span>
              </span>
            ) : (
              items[v]
            )
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{t('pickers.unassigned')}</SelectItem>
        {agents.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('pickers.projectAgents')}</SelectLabel>
            {agents.map((a) => (
              <SelectItem key={a.id} value={a.name}>
                <AgentAvatar agent={a} />
                {a.name}
                <Lock className="size-3 text-muted-foreground" />
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {connected.length > 0 && (
          <SelectGroup>
            <SelectLabel>{t('pickers.connectedAgents')}</SelectLabel>
            {connected.map((n) => (
              <SelectItem key={n} value={n}>
                {icon(n)}
                {n}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  )
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Lock, Pencil, Plus, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Empty } from '#/components/Empty'
import { FacePicker } from '#/components/FacePicker'
import { InfoTip } from '#/components/InfoTip'
import { DelayedLoading, SkeletonCard } from '#/components/Loading'
import { SendBackStatsPanel } from '#/components/SendBackStats'
import { Markdown } from '#/components/Markdown'
import { TrashIcon } from '#/components/TrashIcon'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Textarea } from '#/components/ui/textarea'
import { Tip } from '#/components/ui/tooltip'
import { RichEditor } from '#/components/RichEditor'
import { ProjectsPage } from '#/components/ProjectsPage'
import { isCombined } from '#/lib/combined'
import {
  type Project,
  type ProjectAgent,
  type TicketRow,
  del,
  errorMessage,
  get,
  patch,
  post,
  upload,
} from '#/lib/api'
import { type Character, nextCharacter } from '#/lib/characters'
import { DEFAULT_AGENT_NAMES, FILES_AGENT_NAMES } from '#/lib/constants'
import { hasGitSide } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import { ticketsKey, ticketsQuery } from '#/lib/tickets'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/projects/$id/agents')({
  component: AgentsRoute,
})

function AgentsRoute() {
  const { id } = Route.useParams()
  return isCombined(id) ? <ProjectsPage scope={id} page="nav.agents" /> : <Agents />
}

function Agents() {
  const { t: tr } = useTranslation()
  const { id } = Route.useParams()
  const { data: loaded, error: projectError } = useProject(id)
  // Read after mount: the project may answer before React has hydrated this page (the layout around it asks
  // first), and what is drawn from it would not match the page the server sent, which had no project yet.
  const project = useHydrated() ? loaded : undefined
  // Every ticket, lanes included: an agent can hold a lane as much as a top-level ticket.
  const { data: tickets } = useQuery(ticketsQuery(id, 'all'))
  const [adding, setAdding] = useState(false)
  // What a new agent's report template starts as: the common part every template carries.
  const { data: commonTemplate } = useQuery({
    queryKey: ['run-report-template'],
    queryFn: () => get<{ template: string }>('/api/run-reports/template'),
    enabled: adding,
  })
  // Unknown until the tickets are read: no "reserved" count is shown before then.
  const reservedFor = (a: ProjectAgent) =>
    tickets?.filter((t) => t.assignee.toLowerCase() === a.name.toLowerCase())
  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{tr('projectAgents.title')}</h1>
          <p className="text-sm text-muted-foreground">{tr('projectAgents.text')}</p>
        </div>
        {!adding && (
          <Button className="w-full shrink-0 sm:w-auto" onClick={() => setAdding(true)}>
            <Plus data-icon="inline-start" /> {tr('projectAgents.new')}
          </Button>
        )}
      </div>
      {project && <DefaultAgents projectId={id} agents={project.agents} kinds={project.kinds} />}
      <SendBackStatsPanel projectId={id} />
      {adding && (
        <AgentForm
          projectId={id}
          team={project?.agents ?? []}
          defaultTemplate={commonTemplate?.template}
          onDone={() => setAdding(false)}
        />
      )}
      {!project ? (
        !projectError && (
          <DelayedLoading label={tr('loading.agents')} className="space-y-3">
            <SkeletonCard lines={4} />
            <SkeletonCard lines={4} />
          </DelayedLoading>
        )
      ) : project.agents.length === 0 && !adding ? (
        <Empty>{tr('projectAgents.empty')}</Empty>
      ) : (
        <ul className="space-y-3">
          {project.agents.map((a) => (
            <AgentCard key={a.id} projectId={id} team={project.agents} agent={a} reserved={reservedFor(a)} />
          ))}
        </ul>
      )}
    </div>
  )
}

/** The build and review cycle as agents, one click away, and where the skills that run it install. */
function DefaultAgents({
  projectId,
  agents,
  kinds,
}: {
  projectId: string
  agents: ProjectAgent[]
  kinds: readonly string[]
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const have = new Set(agents.map((a) => a.name.toLowerCase()))
  // A project with no software kind has its maker, not the review cycle.
  const software = hasGitSide(kinds)
  const names: readonly string[] = software ? DEFAULT_AGENT_NAMES : FILES_AGENT_NAMES
  const missing = names.filter((n) => !have.has(n))
  const add = useMutation({
    mutationFn: () =>
      post<{ added: string[]; kept: string[] }>(`/api/projects/${projectId}/agents/defaults`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('projectAgents.added', { names: r.added.join(', ') }))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label={t('projectAgents.defaults.title')}>
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-48 flex-1 space-y-1">
          <h2 className="text-sm font-medium">{t('projectAgents.defaults.title')}</h2>
          {!software ? (
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="projectAgents.defaults.files"
                values={{ path: `/api/mcp?project=${projectId}` }}
                components={{ code: <code className="font-mono" /> }}
              />
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              <Trans i18nKey="projectAgents.defaults.software" components={{ strong: <strong /> }} />
            </p>
          )}
        </div>
        {missing.length > 0 ? (
          <Button
            className="shrink-0"
            variant="outline"
            disabled={add.isPending}
            onClick={() => add.mutate()}
          >
            <Sparkles data-icon="inline-start" />
            {missing.length === names.length
              ? t('projectAgents.defaults.addAll')
              : t('projectAgents.defaults.addNames', { names: missing.join(', ') })}
          </Button>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t('projectAgents.defaults.allAdded')}
          </span>
        )}
      </div>
      <p className="border-t pt-3 text-xs text-muted-foreground">
        <Trans
          i18nKey="projectAgents.defaults.skills"
          components={{ goto: <Link to="/agents" className="underline hover:text-foreground" /> }}
        />
      </p>
    </section>
  )
}

/** An agent's face: its character, and the uploaded picture it shows instead, if it has one. */
type Face = Pick<ProjectAgent, 'character' | 'avatarId' | 'avatarUrl'>

const faceOf = ({ character, avatarId, avatarUrl }: Face): Face => ({ character, avatarId, avatarUrl })

/**
 * Gives an agent another face at once. The changes of one agent are saved one after the other, in the order they were
 * made, and only the last one reads the project again: what is shown never steps back to a face chosen before it. One
 * the board did not take goes back to the last face it has.
 */
function useFace(projectId: string, agent: ProjectAgent) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const key = ['project', projectId]
  const mutationKey = ['agent-face', agent.id]
  /** The face the board has. */
  const saved = useRef<Face>(faceOf(agent))
  /** Counts the faces chosen: a picture still on its way gives way to one chosen after it. */
  const chosen = useRef(0)
  const alone = () => qc.isMutating({ mutationKey }) === 1
  const show = (face: Face) =>
    qc.setQueryData<Project>(
      key,
      (p) => p && { ...p, agents: p.agents.map((a) => (a.id === agent.id ? { ...a, ...face } : a)) },
    )
  const change = useMutation({
    mutationKey,
    scope: { id: mutationKey.join(':') },
    mutationFn: ({ character, avatarId }: Face) =>
      patch<ProjectAgent>(`/api/agents/${agent.id}`, { character, avatarId }),
    onMutate: async (face) => {
      if (alone()) saved.current = faceOf(agent)
      show(face)
      // A read already on its way would bring the old face back.
      await qc.cancelQueries({ queryKey: key, exact: true })
      show(face)
    },
    onSuccess: (a) => {
      saved.current = faceOf(a)
    },
    onError: (err) => {
      if (alone()) show(saved.current)
      toast.error(errorMessage(err))
    },
    onSettled: () => {
      if (!alone()) return
      // Its face is on the project, and on the list the pages of several projects draw from.
      qc.invalidateQueries({ queryKey: key })
      qc.invalidateQueries({ queryKey: ['projects'] })
    },
  })
  const send = useMutation({
    mutationFn: (f: File) => upload(f),
    onMutate: () => ++chosen.current,
    onSuccess: (a, _f, mine) => {
      if (mine === chosen.current)
        change.mutate({ character: agent.character, avatarId: a.id, avatarUrl: a.url })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return {
    busy: send.isPending,
    onPicture: (f: File) => send.mutate(f),
    onCharacter: (character: Character) => {
      chosen.current++
      const before = faceOf(agent)
      // Its own promise: `mutate`'s callbacks are dropped when another pick follows before the answer.
      change.mutateAsync({ character, avatarId: null, avatarUrl: null }).then(
        () => {
          if (before.avatarId === null) return
          // The picture gives way, and comes back with one press.
          toast.success(t('projectAgents.pictureOff', { name: agent.name }), {
            duration: 8000,
            action: {
              label: t('updates.undo'),
              onClick: () => {
                chosen.current++
                change.mutate(before)
              },
            },
          })
        },
        () => {},
      )
    },
  }
}

function AgentCard({
  projectId,
  team,
  agent,
  reserved,
}: {
  projectId: string
  /** Every agent of the project, this one included. */
  team: ProjectAgent[]
  agent: ProjectAgent
  /** Undefined until the tickets are read. */
  reserved: TicketRow[] | undefined
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const remove = useMutation({
    mutationFn: () => del(`/api/agents/${agent.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const face = useFace(projectId, agent)
  if (editing)
    return <AgentForm projectId={projectId} team={team} agent={agent} onDone={() => setEditing(false)} />
  return (
    <li className="rounded-lg border p-4">
      <div className="flex items-start gap-3">
        <FacePicker
          label={t('projectAgents.changeFace', { name: agent.name })}
          character={agent.character}
          picture={agent.avatarUrl}
          others={team.filter((a) => a.id !== agent.id)}
          {...face}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-medium">{agent.name}</span>
            <code className="rounded bg-muted px-1 text-xs text-muted-foreground">@{agent.name}</code>
          </div>
          {reserved === undefined ? (
            <div className="mt-1 h-4" />
          ) : reserved.length > 0 ? (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
              <Lock className="size-3" />
              {reserved.map((tk) => (
                <Link
                  key={tk.id}
                  to="/projects/$id/features/$ticketId"
                  params={{ id: projectId, ticketId: String(tk.id) }}
                  className="hover:text-foreground hover:underline"
                >
                  #{tk.id} {tk.title}
                </Link>
              ))}
            </div>
          ) : (
            <div className="mt-1 text-xs text-muted-foreground">{t('projectAgents.noReserved')}</div>
          )}
        </div>
        <Tip content={t('runsSettings.edit')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('runsSettings.edit')}
            onClick={() => setEditing(true)}
          >
            <Pencil />
          </Button>
        </Tip>
        <AlertDialog>
          <Tip content={t('projectAgents.remove', { name: agent.name })}>
            <AlertDialogTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('projectAgents.remove', { name: agent.name })}
                />
              }
            >
              <TrashIcon />
            </AlertDialogTrigger>
          </Tip>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('projectAgents.removeTitle', { name: agent.name })}</AlertDialogTitle>
              <AlertDialogDescription>
                {reserved?.length ? `${t('projectAgents.removeReserved', { count: reserved.length })} ` : ''}
                {t('projectAgents.removeKept')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('projectAgents.keep')}</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove.mutate()}>
                {t('projectAgents.removeAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      <AgentText
        title={t('projectAgents.instructions')}
        hint={t('projectAgents.instructionsHint')}
        text={agent.instructions}
      />
      <AgentText
        title={t('projectAgents.delegate')}
        hint={t('projectAgents.delegateHint')}
        text={agent.delegation}
        empty={t('projectAgents.delegateEmpty')}
      />
      <AgentText
        title={t('projectAgents.report')}
        hint={t('projectAgents.reportHint')}
        text={agent.reportTemplate}
      />
    </li>
  )
}

/** One of the agent's texts; a long one starts folded, so a page of agents stays readable. */
function AgentText({
  title,
  hint,
  text,
  empty,
}: {
  title: string
  hint: string
  text: string
  empty?: string
}) {
  const { t } = useTranslation()
  const heading = (
    <>
      {title} <span className="font-normal">· {hint}</span>
    </>
  )
  if (!text)
    return (
      <div className="mt-3 border-t pt-3">
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">{heading}</h3>
        <p className="text-sm text-muted-foreground">{empty ?? t('projectAgents.nothingYet')}</p>
      </div>
    )
  return (
    <details className="group mt-3 border-t pt-3" open={text.length <= 1200}>
      <summary className="mb-1 cursor-pointer text-xs font-medium text-muted-foreground select-none">
        {heading}
        <span className="font-normal group-open:hidden">
          {' '}
          · {t('projectAgents.lines', { count: text.split('\n').length })}
        </span>
      </summary>
      <Markdown>{text}</Markdown>
    </details>
  )
}

/** New agent, or editing one: picture, name, its instructions and when to delegate to it. */
function AgentForm({
  projectId,
  team,
  agent,
  defaultTemplate,
  onDone,
}: {
  projectId: string
  /** Every agent of the project. */
  team: ProjectAgent[]
  agent?: ProjectAgent
  /** The common part a new agent's report template starts as, once it is read. */
  defaultTemplate?: string
  onDone: () => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState(agent?.name ?? '')
  const [instructions, setInstructions] = useState(agent?.instructions ?? '')
  const [delegation, setDelegation] = useState(agent?.delegation ?? '')
  const [reportTemplate, setReportTemplate] = useState(agent?.reportTemplate ?? defaultTemplate ?? '')
  // The common part comes from the board a moment after the form opens; it fills the field if it is
  // still untouched.
  useEffect(() => {
    if (!agent && defaultTemplate) setReportTemplate((current) => current || defaultTemplate)
  }, [agent, defaultTemplate])
  // Undefined until it is changed here: a picture that came or went elsewhere meanwhile is then left as it is.
  const [avatar, setAvatar] = useState<{ id: number; url: string } | null>()
  /** Counts the faces chosen, as `useFace` does. */
  const chosen = useRef(0)
  // Unset until one is picked: the board then gives a new agent the one shown here, or the next one free.
  const [character, setCharacter] = useState<Character>()
  const pick = useMutation({
    mutationFn: (f: File) => upload(f),
    onMutate: () => ++chosen.current,
    onSuccess: (a, _f, mine) => mine === chosen.current && setAvatar({ id: a.id, url: a.url }),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        instructions,
        delegation,
        reportTemplate,
        avatarId: avatar && avatar.id,
        character,
      }
      return agent ? patch(`/api/agents/${agent.id}`, body) : post(`/api/projects/${projectId}/agents`, body)
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
      onDone()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <form
      className="space-y-4 rounded-lg border p-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <div className="flex items-end gap-4">
        <div className="space-y-2">
          <Label>{t('projectAgents.picture')}</Label>
          <FacePicker
            label={
              agent ? t('projectAgents.changeFace', { name: agent.name }) : t('projectAgents.chooseFace')
            }
            character={character ?? agent?.character ?? nextCharacter(team.map((a) => a.character))}
            picture={avatar === undefined ? (agent?.avatarUrl ?? null) : (avatar?.url ?? null)}
            others={team.filter((a) => a.id !== agent?.id)}
            busy={pick.isPending}
            onPicture={(f) => pick.mutate(f)}
            onCharacter={(c) => {
              chosen.current++
              setCharacter(c)
              setAvatar(null)
            }}
            className="size-16"
          />
        </div>
        <div className="flex-1 space-y-2">
          <Label htmlFor="agent-name">{t('runsSettings.name')}</Label>
          <Input
            id="agent-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('projectAgents.namePlaceholder')}
            required
            autoFocus
            maxLength={40}
            pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"
            title={t('projectAgents.nameRule')}
          />
        </div>
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <Label>{t('projectAgents.instructions')}</Label>
          <InfoTip
            label={t('infoTip.about', { name: t('projectAgents.instructions') })}
            text={t('projectAgents.instructionsText')}
          />
        </div>
        <RichEditor
          value={instructions}
          onChange={setInstructions}
          minHeight="min-h-40"
          label={t('projectAgents.instructions')}
          placeholder={t('projectAgents.instructionsPlaceholder')}
        />
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <Label>{t('projectAgents.delegate')}</Label>
          <InfoTip
            label={t('infoTip.about', { name: t('projectAgents.delegate') })}
            text={t('projectAgents.delegateText')}
          />
        </div>
        <RichEditor
          value={delegation}
          onChange={setDelegation}
          minHeight="min-h-28"
          label={t('projectAgents.delegate')}
          placeholder={t('projectAgents.delegatePlaceholder')}
        />
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="agent-report-template">{t('projectAgents.templateLabel')}</Label>
          <InfoTip
            label={t('infoTip.about', { name: t('projectAgents.templateLabel') })}
            text={t('projectAgents.templateText')}
          />
        </div>
        <Textarea
          id="agent-report-template"
          value={reportTemplate}
          onChange={(e) => setReportTemplate(e.target.value)}
          className="min-h-40 font-mono text-xs"
          placeholder={t('projectAgents.templatePlaceholder')}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('runsSettings.cancel')}
        </Button>
        <Button type="submit" disabled={save.isPending || pick.isPending || !name.trim()}>
          {agent ? t('connect.save') : t('projectAgents.add')}
        </Button>
      </div>
    </form>
  )
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { ChevronRight, Lock, Pencil, Plus, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ChipTabs } from '#/components/Chips'
import { useDiscardChanges } from '#/components/DiscardChanges'
import { Empty } from '#/components/Empty'
import { FacePicker } from '#/components/FacePicker'
import { InfoTip } from '#/components/InfoTip'
import { LoadFailed } from '#/components/LoadProblem'
import { DelayedLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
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
import { SubmitButton } from '#/components/SubmitButton'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Skeleton } from '#/components/ui/skeleton'
import { TabsContent } from '#/components/ui/tabs'
import { Textarea } from '#/components/ui/textarea'
import { Tip } from '#/components/ui/tooltip'
import { RichEditor, SAVE_BAR, SAVE_BAR_ROOM } from '#/components/RichEditor'
import { ProjectsPage } from '#/components/ProjectsPage'
import { CODE_FIELD } from '#/lib/codeField'
import { AGENT_NAME, agentNameOf } from '#/lib/agents'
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
import { useInlineForm } from '#/lib/inlineForm'
import { hasGitSide } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import { submitKey } from '#/lib/submitKey'
import { cn } from '#/lib/utils'
import { ticketsKey, ticketsQuery } from '#/lib/tickets'
import { useHydrated } from '#/lib/useHydrated'
import { useEntryFlag } from '#/lib/remembered'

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
  const { data, error: projectError } = useProject(id)
  // Read after mount: the project may answer before React has hydrated this page (the layout around it asks
  // first), and what is drawn from it would not match the page the server sent, which had no project yet.
  const hydrated = useHydrated()
  const project = hydrated ? data : undefined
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
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <h1 className={PAGE_TITLE}>{tr('projectAgents.title')}</h1>
          <InfoTip
            label={tr('infoTip.about', { name: tr('projectAgents.title') })}
            text={tr('projectAgents.text')}
          />
        </div>
        {!adding && (
          <Button onClick={() => setAdding(true)}>
            <Plus data-icon="inline-start" /> {tr('projectAgents.new')}
          </Button>
        )}
      </div>
      {/* What there is to add comes first; once it is all there, it is gone. */}
      {project && <DefaultAgents projectId={id} agents={project.agents} kinds={project.kinds} />}
      {adding && (
        <AgentForm
          projectId={id}
          team={project?.agents ?? []}
          defaultTemplate={commonTemplate?.template}
          onDone={() => setAdding(false)}
        />
      )}
      {!project ? (
        projectError ? (
          <LoadFailed error={projectError} />
        ) : (
          <DelayedLoading label={tr('loading.agents')} className="divide-y rounded-lg border">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex h-13 items-center gap-3 px-4">
                <Skeleton className="size-8 rounded-full" />
                <Skeleton className="h-4 w-24" />
              </div>
            ))}
          </DelayedLoading>
        )
      ) : project.agents.length === 0 && !adding ? (
        <Empty>{tr('projectAgents.empty')}</Empty>
      ) : (
        <ul className="divide-y rounded-lg border">
          {project.agents.map((a) => (
            <AgentRow key={a.id} projectId={id} team={project.agents} agent={a} reserved={reservedFor(a)} />
          ))}
        </ul>
      )}
      {/* Under the agents: it stays out of sight until they are there, or it would stand in their place and jump away. */}
      <div hidden={!project && !projectError}>
        <SendBackStatsPanel projectId={id} />
      </div>
    </div>
  )
}

/** The default agents of the project's kind that it does not have. */
function missingDefaults(agents: readonly ProjectAgent[], kinds: readonly string[]): string[] {
  const have = new Set(agents.map((a) => a.name.toLowerCase()))
  // A project with no software kind has its maker, not the review cycle.
  const names: readonly string[] = hasGitSide(kinds) ? DEFAULT_AGENT_NAMES : FILES_AGENT_NAMES
  return names.filter((n) => !have.has(n))
}

/** The build and review cycle as agents (a project with no code: its maker), one click away while any is missing. */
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
  const software = hasGitSide(kinds)
  const missing = missingDefaults(agents, kinds)
  const add = useMutation({
    mutationFn: () =>
      post<{ added: string[]; kept: string[] }>(`/api/projects/${projectId}/agents/defaults`, {}),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('projectAgents.added', { names: r.added.join(', ') }))
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  if (!missing.length) return null
  return (
    <section
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border px-4 py-3"
      aria-label={t('projectAgents.defaults.title')}
    >
      <div className="flex items-center gap-1">
        <h2 className="text-sm font-medium">{t('projectAgents.defaults.title')}</h2>
        <InfoTip
          label={t('infoTip.about', { name: t('projectAgents.defaults.title') })}
          text={
            software ? (
              t('projectAgents.defaults.software')
            ) : (
              <Trans
                i18nKey="projectAgents.defaults.files"
                values={{ path: `/api/mcp?project=${projectId}` }}
                components={{ code: <code className="font-mono" /> }}
              />
            )
          }
        />
      </div>
      <Button variant="outline" disabled={add.isPending} onClick={() => add.mutate()}>
        <Sparkles data-icon="inline-start" />
        {missing.length === (software ? DEFAULT_AGENT_NAMES : FILES_AGENT_NAMES).length
          ? t('projectAgents.defaults.addAll')
          : t('projectAgents.defaults.addNames', { names: missing.join(', ') })}
      </Button>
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
      const before = saved.current
      saved.current = faceOf(a)
      if (before.avatarId === null || a.avatarId !== null) return
      // The picture gave way, and comes back with one press.
      toast.success(t('projectAgents.pictureOff', { name: agent.name }), {
        duration: 8000,
        action: { label: t('updates.undo'), onClick: () => choose(before) },
      })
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
  const choose = (face: Face) => {
    chosen.current++
    change.mutate(face)
  }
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
    onCharacter: (character: Character) => choose({ character, avatarId: null, avatarUrl: null }),
  }
}

/** An agent by its name; what it works by opens under it. */
function AgentRow({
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
  // Its tickets are links: a Back from one finds the agent open, as it was left.
  const [open, setOpen] = useEntryFlag(`team.${agent.id}`)
  const remove = useMutation({
    mutationFn: () => del(`/api/agents/${agent.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
      return qc.invalidateQueries({ queryKey: ['project', projectId] })
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const face = useFace(projectId, agent)
  // Removed: gone at once, and back if the board refuses.
  if (remove.isPending) return null
  if (editing)
    return (
      <li>
        <AgentForm projectId={projectId} team={team} agent={agent} onDone={() => setEditing(false)} />
      </li>
    )
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-center gap-3">
        <FacePicker
          label={t('projectAgents.changeFace', { name: agent.name })}
          character={agent.character}
          picture={agent.avatarUrl}
          others={team.filter((a) => a.id !== agent.id)}
          className="size-10"
          {...face}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="inline-flex max-w-full items-center gap-1 rounded-sm text-left font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* The arrow before the words, as in every other fold (FoldSummary). */}
            <ChevronRight
              className={cn(
                'size-4 shrink-0 text-muted-foreground transition-transform',
                open && 'rotate-90',
              )}
              aria-hidden
            />
            <span className="min-w-0 wrap-anywhere">{agent.name}</span>
          </button>
          {!!reserved?.length && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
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
          )}
        </div>
        <Tip content={t('runsSettings.edit')}>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('runsSettings.editRun', { name: agent.name })}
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
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
                {t('projectAgents.removeAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {open && <AgentTexts agent={agent} />}
    </li>
  )
}

/** What an agent works by: its three texts, one at a time. */
function AgentTexts({ agent }: { agent: ProjectAgent }) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<'instructions' | 'delegate' | 'report'>('instructions')
  const texts = {
    instructions: { text: agent.instructions, empty: t('projectAgents.nothingYet') },
    delegate: { text: agent.delegation, empty: t('projectAgents.delegateEmpty') },
    report: { text: agent.reportTemplate, empty: t('projectAgents.nothingYet') },
  }
  return (
    <div className="pt-3 pb-1.5 sm:pl-13">
      <ChipTabs
        value={tab}
        onChange={setTab}
        listClassName="edge-fade max-w-full overflow-x-auto"
        chips={[
          { key: 'instructions', label: t('projectAgents.instructions') },
          { key: 'delegate', label: t('projectAgents.delegate') },
          { key: 'report', label: t('projectAgents.report') },
        ]}
      >
        <TabsContent value={tab} className="pt-1">
          {texts[tab].text ? (
            <Markdown>{texts[tab].text}</Markdown>
          ) : (
            <p className="text-muted-foreground">{texts[tab].empty}</p>
          )}
        </TabsContent>
      </ChipTabs>
    </div>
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
  // Long, and seldom changed: folded until it is asked for.
  const [templateOpen, setTemplateOpen] = useState(false)
  // Undefined until it is changed here: a picture that came or went elsewhere meanwhile is then left as it is.
  const [avatar, setAvatar] = useState<{ id: number; url: string } | null>()
  /** Counts the faces chosen, as `useFace` does. */
  const chosen = useRef(0)
  // Unset until one is picked: the board then gives a new agent the one shown here, or the next one free.
  const [character, setCharacter] = useState<Character>()
  // What it will be called: the spaces of the name typed as hyphens. A name in other letters is refused beside it.
  const called = agentNameOf(name)
  const refused = called !== '' && !AGENT_NAME.test(called)
  const nameField = useRef<HTMLInputElement>(null)
  const changed =
    called !== (agent?.name ?? '') ||
    instructions !== (agent?.instructions ?? '') ||
    delegation !== (agent?.delegation ?? '') ||
    reportTemplate !== (agent?.reportTemplate ?? defaultTemplate ?? '') ||
    avatar !== undefined ||
    character !== undefined
  const pick = useMutation({
    mutationFn: (f: File) => upload(f),
    onMutate: () => ++chosen.current,
    onSuccess: (a, _f, mine) => mine === chosen.current && setAvatar({ id: a.id, url: a.url }),
    onError: (err) => toast.error(errorMessage(err)),
  })
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: called,
        instructions,
        delegation,
        reportTemplate,
        avatarId: avatar && avatar.id,
        character,
      }
      return agent ? patch(`/api/agents/${agent.id}`, body) : post(`/api/projects/${projectId}/agents`, body)
    },
    // The form stays until the page has what was saved.
    onSuccess: async () => {
      qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      onDone()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const { cancel, question } = useDiscardChanges(changed && !save.isPending, onDone, {
    why: t('discardChanges.form'),
  })
  const onKeyDown = useInlineForm(cancel)
  return (
    <form
      onKeyDown={onKeyDown}
      onKeyDownCapture={submitKey}
      // An agent's own row is its frame; a new one has none yet.
      className={cn('space-y-4 p-4', !agent && 'rounded-lg border')}
      onSubmit={(e) => {
        e.preventDefault()
        if (refused) nameField.current?.focus()
        else save.mutate()
      }}
    >
      <div className="flex items-start gap-4">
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
            ref={nameField}
            id="agent-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('projectAgents.namePlaceholder')}
            {...CODE_FIELD}
            required
            autoFocus
            maxLength={40}
            aria-invalid={refused || undefined}
            aria-describedby="agent-name-note"
          />
          <p id="agent-name-note" role="status" className="text-xs text-muted-foreground empty:hidden">
            {refused ? (
              <span className="text-destructive">{t('projectAgents.nameRule')}</span>
            ) : (
              called !== name.trim() && t('projectAgents.called', { name: `@${called}` })
            )}
          </p>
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
          caretRoom={SAVE_BAR_ROOM}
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
          caretRoom={SAVE_BAR_ROOM}
          label={t('projectAgents.delegate')}
          placeholder={t('projectAgents.delegatePlaceholder')}
        />
      </div>
      <div className="space-y-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-expanded={templateOpen}
            onClick={() => setTemplateOpen(!templateOpen)}
            className="inline-flex items-center gap-1 rounded-sm text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* The arrow before the words, as in every other fold (FoldSummary). */}
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform',
                templateOpen && 'rotate-90',
              )}
              aria-hidden
            />
            {t('projectAgents.templateLabel')}
          </button>
          <InfoTip
            label={t('infoTip.about', { name: t('projectAgents.templateLabel') })}
            text={t('projectAgents.templateText')}
          />
        </div>
        {templateOpen && (
          <Textarea
            aria-label={t('projectAgents.templateLabel')}
            value={reportTemplate}
            onChange={(e) => setReportTemplate(e.target.value)}
            className="max-h-96 min-h-40 font-mono text-xs"
            placeholder={t('projectAgents.templatePlaceholder')}
          />
        )}
      </div>
      <div className={SAVE_BAR}>
        <Button type="button" variant="ghost" size="sm" onClick={cancel}>
          {t('common.cancel')}
        </Button>
        <SubmitButton
          size="sm"
          missing={[!name.trim() && { label: t('runsSettings.name'), field: 'agent-name' }]}
          disabled={save.isPending || pick.isPending || (!!agent && !changed)}
        >
          {save.isPending
            ? t(agent ? 'postTools.saving' : 'common.creating')
            : t(agent ? 'postTools.save' : 'newTicket.create')}
        </SubmitButton>
      </div>
      {question}
    </form>
  )
}

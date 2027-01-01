import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { FolderGit2, Plus } from 'lucide-react'
import { type CSSProperties, useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { AssigneeSelect } from '#/components/AssigneeSelect'
import { AnnotateImage, useAnnotations } from '#/components/AnnotateImage'
import { InfoTip } from '#/components/InfoTip'
import { ComplexitySelect } from '#/components/Complexity'
import { WorkflowSelect } from '#/components/WorkflowSelect'
import { PendingFiles, useFileDrop, useUploads } from '#/components/PendingFiles'
import { RepoDialog } from '#/components/RepoDialog'
import { RichEditor } from '#/components/RichEditor'
import { StatusSelect } from '#/components/StatusSelect'
import { TagsInput, useTagChoices, useTagExample } from '#/components/TagsInput'
import { ProjectField } from '#/components/ProjectField'
import { ListInput } from '#/components/ListInput'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { SubmitButton } from '#/components/SubmitButton'
import { Button } from '#/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Skeleton } from '#/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { errorMessage, post, type Ticket, type TicketFull } from '#/lib/api'
import { DEFAULT_COMPLEXITY, type Complexity } from '#/lib/constants'
import { isCombined } from '#/lib/combined'
import { useDraftFields } from '#/lib/draft'
import { hasGitSide } from '#/lib/kinds'
import { useProject, useProjects } from '#/lib/project'
import { recall, remember, useRemembered } from '#/lib/remembered'
import { parseScope, projectsIn } from '#/lib/scope'
import { newTicketStage, nextTicketStage } from '#/lib/stages'
import { submitKey } from '#/lib/submitKey'
import { addTags, overTagLimits } from '#/lib/tags'
import { addTasks } from '#/lib/tasks'
import { ticketsKey } from '#/lib/tickets'
import { cn } from '#/lib/utils'

/** What a person fills in. The review level is not here: it is Mid each time the window opens. */
interface Fields {
  title: string
  body: string
  tasks: string[]
  /** The task and the tag still being typed. */
  taskText: string
  tagText: string
  tags: string[]
  assignee: string
  repo: string
  stage: string
  /** The ticket's own workflow; none follows the project's. */
  workflow: string | null
  /** The project the assignee, repository, stage and workflow were picked in: they are its own. */
  pickedIn: string
  /** Of several projects, the one chosen for it; '' while none was. */
  project: string
}

const NO_PICKS: Pick<Fields, 'assignee' | 'repo' | 'stage' | 'workflow'> = {
  assignee: '',
  repo: '',
  stage: '',
  workflow: null,
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const texts = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []

const lastRepoKey = (projectId: string) => `new-ticket.repo.${projectId}`

const FORM = {
  empty: {
    title: '',
    body: '',
    tasks: [],
    taskText: '',
    tagText: '',
    tags: [],
    ...NO_PICKS,
    pickedIn: '',
    project: '',
  } as Fields,
  written: (f: Fields) =>
    [f.title, f.body, f.taskText, f.tagText].some((v) => v.trim()) || f.tasks.length + f.tags.length > 0,
  read: (stored: Record<string, unknown>): Fields => ({
    title: text(stored.title),
    body: text(stored.body),
    tasks: texts(stored.tasks),
    taskText: text(stored.taskText),
    tagText: text(stored.tagText),
    tags: texts(stored.tags),
    assignee: text(stored.assignee),
    repo: text(stored.repo),
    stage: text(stored.stage),
    workflow: text(stored.workflow) || null,
    pickedIn: text(stored.pickedIn),
    project: text(stored.project),
  }),
}

/** The project the last new ticket of this browser was for. */
const LAST_PROJECT = 'new-ticket.project'

/**
 * A new top-level ticket, or with `parent` a new lane of that ticket. What is filled in stays in this browser
 * until the ticket is made or started over, also when the page is left. Files for the instructions
 * (attach, paste or drop anywhere on the dialog) upload as they are added and go with the ticket
 * when it is created. A ticket starts in the stage picked here, the first open one (Backlog) unless
 * another is picked, at the review level picked here (Mid unless changed); a lane has neither to pick,
 * so it starts where the server puts it (To do) at its parent's level. One written for an agent to pick up
 * next (`forAgent`) opens on the stage agents look in (To do) instead.
 *
 * `projectId` may be several projects (as an address writes them): the first field then says which one the
 * ticket is for, and the fields that are a project's own follow it.
 */
export function NewTicket({
  projectId: picks,
  parent,
  open: externalOpen,
  onOpenChange,
  trigger = true,
  forAgent = false,
  onCreated,
}: {
  projectId: string
  parent?: TicketFull
  /** Its open state, when another control opens it (the command palette). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** False when another control draws the trigger. */
  trigger?: boolean
  /** The ticket is for an agent to pick up next: its stage opens on the one agents look in. */
  forAgent?: boolean
  /** The ticket it made, for a page that does not show the board it went to. */
  onCreated?: (ticket: Ticket) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // Of several projects: the one chosen here, else the last one a ticket was made for, else the first.
  const several = isCombined(picks)
  const { data: allProjects } = useProjects()
  const projects = several ? projectsIn(parseScope(picks), allProjects ?? []) : []
  const last = useRemembered(LAST_PROJECT)
  const offered = (id: string | null) => projects.some((p) => String(p.id) === id)
  const [internalOpen, setInternalOpen] = useState(false)
  const open = externalOpen ?? internalOpen
  const { fields, set, clear, kept } = useDraftFields(parent ? `lane.${parent.id}` : 'ticket', open, FORM)
  const projectId = !several
    ? picks
    : offered(fields.project)
      ? fields.project
      : offered(last)
        ? last!
        : String(projects[0]?.id ?? '')
  // Among several, the project is read once the dialog is open: a closed one asks for nothing.
  const read = several && !open ? '' : projectId
  const setOpen = (next: boolean) => {
    setInternalOpen(next)
    onOpenChange?.(next)
  }
  const { title, body, tasks, taskText, tagText, tags } = fields
  // The repository, stage, workflow and assignee picked are the project's own: in another project they start
  // over, as the draft (title, text, tasks, tags, files) is kept.
  const { assignee, repo, stage, workflow } = fields.pickedIn === projectId ? fields : NO_PICKS
  const pick = (change: Partial<typeof NO_PICKS>) =>
    set({ assignee, repo, stage, workflow, ...change, pickedIn: projectId })
  // What Start over took away, offered back in its place until something is written again.
  const [before, setBefore] = useState<Fields | null>(null)
  const { data: project, isPending: projectPending } = useProject(read)
  const repos = project?.repos ?? []
  // The board refuses a software project's ticket while the project has no repository. The dialog says so as it
  // opens, with the way on, not once the whole ticket is written.
  const needsRepo = !parent && project !== undefined && hasGitSide(project.kinds) && repos.length === 0
  const [addingRepo, setAddingRepo] = useState(false)
  const titleInput = useRef<HTMLInputElement>(null)
  // Every kind has workflows of its own (the presets its kinds offer), so the picker is shown for every project.
  const hasWorkflow = !parent
  // With one repository the Workflow field fills the cell under Stage and Complexity; Tags spans both rows.
  const stacked = hasWorkflow && repos.length <= 1
  // The repository of the last ticket made here; the first of the list until one was. A lane has its parent's. A
  // project with no git side has no repo for its tickets unless one is picked: the repos it still holds stay out.
  const lastRepo =
    open && !parent
      ? recall(
          lastRepoKey(projectId),
          repos.map((r) => String(r.id)),
        )
      : undefined
  const repoId =
    repo ||
    String(parent?.repoId ?? (hasGitSide(project?.kinds) ? (lastRepo ?? repos[0]?.id) : undefined) ?? '')
  const [complexity, setComplexity] = useState<Complexity>(DEFAULT_COMPLEXITY)
  // Sent as the stage's key: the kind `open` would resolve to To do. None until the stages have loaded.
  const firstStage = forAgent ? nextTicketStage : newTicketStage
  const status = parent ? undefined : stage || firstStage(project?.stages ?? [])?.key
  // A ticket waits for its stage, so that leaving it alone always means the one shown.
  const ready = Boolean(projectId && (parent || status)) && !needsRepo
  // A top-level ticket starts with the project's default phases, the tasks typed here under the first.
  const phases = parent ? [] : (project?.defaultPhases ?? [])
  // Tags the server would refuse: the field says why, and Create waits until they are fixed.
  const over = overTagLimits(tags, tagText)
  const tagsOver = over.tooMany || over.tooLong
  const tagChoices = useTagChoices(read, tags)
  const tagExample = useTagExample(read, t('newTicket.tagsPlaceholder'))
  const files = useUploads()
  // A picture opens the canvas before it joins the list; the rest go straight in.
  const annotate = useAnnotations(files.add)
  const fileInput = useRef<HTMLInputElement>(null)
  const drop = useFileDrop(annotate.add)
  // The heading's height: a new lane's names its parent, whose title can wrap over many lines.
  const [headHeight, setHeadHeight] = useState(0)
  const measureHead = useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const measure = () => setHeadHeight(el.offsetHeight)
    measure()
    const resized = new ResizeObserver(measure)
    resized.observe(el)
    return () => resized.disconnect()
  }, [])
  // Room kept around the caret: a gap below the heading, and above the one-button footer (65px) with
  // a gap. The browser keeps it as the fields' scroll padding, the instructions editor as its own.
  const caretRoom = { top: headHeight + 16, bottom: 96 }
  const create = useMutation({
    mutationFn: () =>
      post<Ticket>(`/api/projects/${projectId}/tickets`, {
        title,
        body,
        assignee,
        tags: addTags(tags, tagText),
        parentId: parent?.id,
        status,
        // A lane has no picker: it copies its parent's level on the server.
        complexity: parent ? undefined : complexity,
        workflowPreset: parent ? undefined : (workflow ?? undefined),
        repoId: repoId ? Number(repoId) : undefined,
        tasks: addTasks(tasks, taskText),
        attachmentIds: files.ids,
      }),
    // The window stays until the page behind it has the ticket.
    onSuccess: async (created) => {
      if (!parent) remember(LAST_PROJECT, projectId)
      // Its tags are the project's used ones now, offered under the next ticket's field.
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      // The projects' ticket counts: Getting started's last step ticks on the first one.
      qc.invalidateQueries({ queryKey: ['projects'] })
      if (!parent && repos.length > 1) remember(lastRepoKey(projectId), repoId)
      await Promise.all([
        qc.invalidateQueries({ queryKey: ticketsKey(projectId) }),
        parent && qc.invalidateQueries({ queryKey: ['ticket', String(parent.id)] }),
      ])
      setOpen(false)
      clear()
      setBefore(null)
      files.clear()
      onCreated?.(created)
    },
    onError: (err) => {
      toast.error(errorMessage(err))
      // The form was locked, which took the focus: back to it, to try again.
      requestAnimationFrame(() => titleInput.current?.focus())
    },
  })
  // Mid each time it opens, after a create too; the other fields are kept as typed.
  useEffect(() => {
    if (open) setComplexity(DEFAULT_COMPLEXITY)
  }, [open])
  // The button that added the repository goes with its note: the focus goes on to the title.
  const neededRepo = useRef(false)
  useEffect(() => {
    if (neededRepo.current && !needsRepo && open) titleInput.current?.focus()
    neededRepo.current = needsRepo
  }, [needsRepo, open])
  const titleText = parent ? t('newTicket.newLane') : t('newTicket.newTicket')
  // On what was written before, the window offers an empty one; and that one, what it took away.
  const swap = (to: Fields | null) => {
    setBefore(to ? null : fields)
    if (to) set(to)
    else clear()
    titleInput.current?.focus()
  }
  const aside = FORM.written(fields)
    ? kept && { label: t('newTicket.startOver'), act: () => swap(null) }
    : before && { label: t('annotate.undo'), act: () => swap(before) }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Mid each time it opens, after a create too; the other fields are kept as typed.
        if (next) setComplexity(DEFAULT_COMPLEXITY)
        setOpen(next)
      }}
    >
      {trigger && (
        <DialogTrigger
          render={<Button size={parent ? 'sm' : 'default'} variant={parent ? 'outline' : 'default'} />}
        >
          <Plus data-icon="inline-start" /> {titleText}
        </DialogTrigger>
      )}
      {/* Long instructions, tasks or files scroll the form, which never outgrows the screen; the
          heading and the footer stick to its ends, so Create and the close button stay in reach. The
          caret is kept clear of them: below the heading as tall as it is, above the one-button footer. */}
      <DialogContent
        {...(!create.isPending && drop.props)}
        className={cn('p-0 *:data-[slot=dialog-close]:z-20 sm:max-w-xl', drop.className)}
      >
        <form
          // Locked while it is on its way: what is typed then would be in neither the ticket nor the next one.
          inert={create.isPending}
          onKeyDownCapture={submitKey}
          className="max-h-[calc(100dvh-2rem)] space-y-4 overflow-y-auto p-4"
          style={
            {
              scrollPaddingTop: caretRoom.top,
              scrollPaddingBottom: caretRoom.bottom,
              // The editor's buttons stay right under the heading, which is pinned into the form's padding.
              '--editor-top': `${headHeight - 16}px`,
            } as CSSProperties
          }
          onSubmit={(e) => {
            e.preventDefault()
            if (!files.uploading && ready && !tagsOver) create.mutate()
          }}
        >
          <DialogHeader
            ref={measureHead}
            className="sticky -top-4 z-10 -mx-4 -mt-4 mb-0 rounded-t-xl bg-popover p-4"
          >
            <DialogTitle>{titleText}</DialogTitle>
            {parent && (
              <DialogDescription>
                <Trans
                  i18nKey="newTicket.partOf"
                  values={{ title: parent.title }}
                  components={{ parent: <span className="text-foreground" /> }}
                />{' '}
                {(parent.branch || parent.baseBranch) && (
                  <InfoTip
                    label={t('infoTip.about', { name: t('ticketPage.branch') })}
                    text={
                      <Trans
                        i18nKey="newTicket.branchesOff"
                        values={{ branch: parent.branch || parent.baseBranch }}
                        components={{ branch: <span className="font-mono" /> }}
                      />
                    }
                    className="align-middle"
                  />
                )}
              </DialogDescription>
            )}
          </DialogHeader>
          {needsRepo && (
            <div className="flex flex-col gap-3 rounded-lg border bg-muted/50 p-3 text-sm sm:flex-row sm:items-center">
              <p className="min-w-0 flex-1">
                <Trans
                  i18nKey="newTicket.needsRepo"
                  components={{
                    kinds: (
                      <Link
                        to="/projects/$id/settings"
                        params={{ id: projectId }}
                        onClick={() => setOpen(false)}
                        className="underline underline-offset-2"
                      />
                    ),
                  }}
                />
              </p>
              <Button type="button" size="sm" onClick={() => setAddingRepo(true)}>
                <FolderGit2 data-icon="inline-start" /> {t('repoDialog.add')}
              </Button>
            </div>
          )}
          {several && (
            <div className="space-y-2">
              <Label htmlFor="ticket-project">{t('projectSwitcher.project')}</Label>
              <ProjectField
                id="ticket-project"
                projects={projects}
                value={projectId}
                // Kept until the ticket is made: the draft goes on in the project chosen for it.
                onChange={(project) => set({ project })}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="t">{t('newTicket.title')}</Label>
            <Input
              ref={titleInput}
              id="t"
              value={title}
              onChange={(e) => set({ title: e.target.value })}
              required
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label>{t('newTicket.instructions')}</Label>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? [])
                if (picked.length) annotate.add(picked)
                // Clear it, so picking a file that was just removed registers again.
                e.target.value = ''
              }}
            />
            <RichEditor
              value={body}
              onChange={(body) => set({ body })}
              onFiles={annotate.add}
              onAttach={() => fileInput.current?.click()}
              // One rem under the old height, which helps pay for the Workflow field: the empty dialog fits
              // the screen with room left for a task to be added without it running out of height.
              minHeight="min-h-28"
              caretRoom={caretRoom}
              label={t('newTicket.instructions')}
              placeholder={t('newTicket.instructionsPlaceholder')}
            />
            {files.files.length > 0 && (
              <div className="flex flex-wrap items-end gap-3 pt-1">
                <PendingFiles
                  files={files.files}
                  onChange={files.setFiles}
                  uploading={files.isUploading}
                  thumbnails
                />
              </div>
            )}
          </div>
          <div className="space-y-2">
            {/* Not `tasks`: the ticket page's Tasks card has that id, and a lane is made on that page. */}
            <div className="flex items-center gap-1.5">
              <Label htmlFor="new-ticket-tasks">{t('newTicket.initialTasks')}</Label>
              {phases.length > 0 && (
                <InfoTip
                  label={t('infoTip.about', { name: t('newTicket.initialTasks') })}
                  text={t('newTicket.phases', { phases: phases.join(', '), first: phases[0] })}
                />
              )}
            </div>
            <ListInput
              id="new-ticket-tasks"
              value={tasks}
              onChange={(tasks) => set({ tasks })}
              text={taskText}
              onTextChange={(taskText) => set({ taskText })}
            />
            {!parent && projectPending && (
              <DelayedLoading label={t('loading.projectPhases')}>
                <SkeletonText lines={2} />
              </DelayedLoading>
            )}
          </div>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            {/* A top-level ticket's Stage and level share a row: Stage takes what the level leaves of the cell. */}
            {!parent && (
              <div className="flex gap-4">
                {!status && projectPending && (
                  <div className="min-w-0 flex-1 space-y-2">
                    <Label>{t('newTicket.stage')}</Label>
                    <DelayedLoading label={t('loading.stages')}>
                      <Skeleton className="h-8 w-full" />
                    </DelayedLoading>
                  </div>
                )}
                {status && (
                  <div className="min-w-0 flex-1 space-y-2">
                    <Label htmlFor="stage">{t('newTicket.stage')}</Label>
                    <StatusSelect
                      id="stage"
                      stages={project?.stages ?? []}
                      value={status}
                      onChange={(stage) => pick({ stage })}
                      size="default"
                      className="w-full"
                    />
                  </div>
                )}
                <div className="w-28 space-y-2">
                  <Label htmlFor="complexity">{t('newTicket.complexity')}</Label>
                  <ComplexitySelect
                    id="complexity"
                    value={complexity}
                    onChange={setComplexity}
                    size="default"
                    className="w-full"
                  />
                </div>
              </div>
            )}
            {repos.length > 1 && (
              <div className="space-y-2">
                <Label htmlFor="repo">{t('newTicket.repository')}</Label>
                <Select
                  value={repoId}
                  onValueChange={(v) => pick({ repo: v as string })}
                  items={Object.fromEntries(repos.map((r) => [String(r.id), r.name]))}
                >
                  <SelectTrigger id="repo" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {repos.map((r) => (
                      <SelectItem key={r.id} value={String(r.id)}>
                        {r.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {parent && (
              <div className="space-y-2">
                <Label htmlFor="assignee">{t('newTicket.assignee')}</Label>
                <AssigneeSelect id="assignee" value={assignee} onChange={(assignee) => pick({ assignee })} />
              </div>
            )}
            <div className={cn('space-y-2', stacked && 'sm:row-span-2')}>
              <Label htmlFor="tags">{t('newTicket.tags')}</Label>
              <TagsInput
                id="tags"
                value={tags}
                onChange={(tags) => set({ tags })}
                text={tagText}
                onTextChange={(tagText) => set({ tagText })}
                placeholder={tagExample}
                choices={tagChoices}
              />
            </div>
            {/* A lane follows its parent's workflow. It goes under
                Stage and Complexity, in the room Tags' suggestions leave beside them, so it adds no row. */}
            {hasWorkflow && (
              <div className="min-w-0 space-y-2">
                <Label htmlFor="workflow">{t('newTicket.workflow')}</Label>
                <WorkflowSelect
                  id="workflow"
                  projectId={projectId}
                  value={workflow}
                  onChange={(workflow) => pick({ workflow })}
                  size="default"
                  className="w-full min-w-0"
                />
              </div>
            )}
          </div>
          <DialogFooter
            className={cn(
              'sticky -bottom-4 z-10 bg-popover bg-linear-to-b from-muted/50 to-muted/50',
              // One row on a phone too: the caret is kept clear of a footer this high.
              aside && 'flex-row',
            )}
          >
            {aside && (
              <Button type="button" variant="ghost" className="sm:mr-auto" onClick={aside.act}>
                {aside.label}
              </Button>
            )}
            <SubmitButton
              className={cn(aside && 'max-sm:flex-1')}
              missing={[!title.trim() && { label: t('newTicket.title'), field: 't' }]}
              disabled={create.isPending || files.uploading || !ready || tagsOver}
            >
              {files.uploading
                ? t('newTicket.uploading')
                : create.isPending
                  ? t('common.creating')
                  : t('newTicket.create')}
            </SubmitButton>
          </DialogFooter>
        </form>
        {/* Beside the form, not in it: its own submit must not send the ticket. */}
        {needsRepo && (
          <RepoDialog open={addingRepo} onOpenChange={setAddingRepo} defaultProjectId={Number(projectId)} />
        )}
        <AnnotateImage
          file={annotate.current}
          onAttach={annotate.attach}
          onAttachOriginal={annotate.attachOriginal}
          onCancel={annotate.cancel}
          finalFocus={annotate.finalFocus}
        />
      </DialogContent>
    </Dialog>
  )
}

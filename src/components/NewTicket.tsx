import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { AssigneeSelect } from '#/components/AssigneeSelect'
import { AnnotateImage, useAnnotations } from '#/components/AnnotateImage'
import { InfoTip } from '#/components/InfoTip'
import { ComplexitySelect } from '#/components/Complexity'
import { WorkflowSelect } from '#/components/WorkflowSelect'
import { PendingFiles, useFileDrop, useUploads } from '#/components/PendingFiles'
import { RichEditor } from '#/components/RichEditor'
import { StatusSelect } from '#/components/StatusSelect'
import { TagsInput, useTagChoices } from '#/components/TagsInput'
import { ProjectField } from '#/components/ProjectField'
import { ListInput } from '#/components/ListInput'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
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
import { hasGitSide } from '#/lib/kinds'
import { isCombined } from '#/lib/combined'
import { useProject, useProjects } from '#/lib/project'
import { remember, useRemembered } from '#/lib/remembered'
import { parseScope, projectsIn } from '#/lib/scope'
import { newTicketStage } from '#/lib/stages'
import { addTags, overTagLimits } from '#/lib/tags'
import { addTasks } from '#/lib/tasks'
import { ticketsKey } from '#/lib/tickets'
import { cn } from '#/lib/utils'

/** The project the last new ticket of this browser was for. */
const LAST_PROJECT = 'new-ticket.project'

/**
 * A new top-level ticket, or with `parent` a new lane of that ticket. Files for the instructions
 * (attach, paste or drop anywhere on the dialog) upload as they are added and go with the ticket
 * when it is created. A ticket starts in the stage picked here, the first open one (Backlog) unless
 * another is picked, at the review level picked here (Mid unless changed); a lane has neither to pick,
 * so it starts where the server puts it (To do) at its parent's level.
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
}: {
  projectId: string
  parent?: TicketFull
  /** Its open state, when another control opens it (the command palette). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** False when another control draws the trigger. */
  trigger?: boolean
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  // Of several projects: the one chosen here, else the last one a ticket was made for, else the first.
  const several = isCombined(picks)
  const { data: allProjects } = useProjects()
  const projects = several ? projectsIn(parseScope(picks), allProjects ?? []) : []
  const [chosen, setChosen] = useState<string | null>(null)
  const last = useRemembered(LAST_PROJECT)
  const offered = (id: string | null) => projects.some((p) => String(p.id) === id)
  const projectId = !several
    ? picks
    : offered(chosen)
      ? chosen!
      : offered(last)
        ? last!
        : String(projects[0]?.id ?? '')
  const [internalOpen, setInternalOpen] = useState(false)
  const open = externalOpen ?? internalOpen
  // Among several, the project is read once the dialog is open: a closed one asks for nothing.
  const read = several && !open ? '' : projectId
  const setOpen = (next: boolean) => {
    setInternalOpen(next)
    onOpenChange?.(next)
  }
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [tasks, setTasks] = useState<string[]>([])
  const [taskText, setTaskText] = useState('')
  const [assignee, setAssignee] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [tagText, setTagText] = useState('')
  const { data: project, isPending: projectPending } = useProject(read)
  const [picked, setPicked] = useState('')
  const repos = project?.repos ?? []
  // Every kind has workflows of its own (the presets its kinds offer), so the picker is shown for every project.
  const hasWorkflow = !parent
  // With one repository the Workflow field fills the cell under Stage and Complexity; Tags spans both rows.
  const stacked = hasWorkflow && repos.length <= 1
  // A project with no git side has no repo for its tickets unless one is picked: the repos it still holds stay out.
  const repoId =
    picked || String(parent?.repoId ?? (hasGitSide(project?.kinds) ? repos[0]?.id : undefined) ?? '')
  const [stage, setStage] = useState('')
  const [complexity, setComplexity] = useState<Complexity>(DEFAULT_COMPLEXITY)
  // The ticket's own workflow; none follows the project's.
  const [workflow, setWorkflow] = useState<string | null>(null)
  // The repository, stage, workflow and assignee picked are the project's own: when the project changes (the
  // page stays mounted) they start over, as the draft (title, text, tasks, tags, files) is kept.
  const [pickedIn, setPickedIn] = useState(projectId)
  if (pickedIn !== projectId) {
    setPickedIn(projectId)
    setPicked('')
    setStage('')
    setWorkflow(null)
    setAssignee('')
  }
  // Sent as the stage's key: the kind `open` would resolve to To do. None until the stages have loaded.
  const status = parent ? undefined : stage || newTicketStage(project?.stages ?? [])?.key
  // A ticket waits for its stage, so that leaving it alone always means Backlog.
  const ready = Boolean(projectId && (parent || status))
  // A top-level ticket starts with the project's default phases, the tasks typed here under the first.
  const phases = parent ? [] : (project?.defaultPhases ?? [])
  // Tags the server would refuse: the field says why, and Create waits until they are fixed.
  const over = overTagLimits(tags, tagText)
  const tagsOver = over.tooMany || over.tooLong
  const tagChoices = useTagChoices(read, tags)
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
    onSuccess: () => {
      if (!parent) remember(LAST_PROJECT, projectId)
      setChosen(null)
      qc.invalidateQueries({ queryKey: ticketsKey(projectId) })
      // Its tags are the project's used ones now, offered under the next ticket's field.
      qc.invalidateQueries({ queryKey: ['project', projectId] })
      // The projects' ticket counts: Getting started's last step ticks on the first one.
      qc.invalidateQueries({ queryKey: ['projects'] })
      if (parent) qc.invalidateQueries({ queryKey: ['ticket', String(parent.id)] })
      setOpen(false)
      setTitle('')
      setBody('')
      setTasks([])
      setTaskText('')
      setAssignee('')
      setTags([])
      setTagText('')
      setStage('')
      setWorkflow(null)
      files.clear()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  // Mid each time it opens, after a create too; the other fields are kept as typed.
  useEffect(() => {
    if (open) setComplexity(DEFAULT_COMPLEXITY)
  }, [open])
  const titleText = parent ? t('newTicket.newLane') : t('newTicket.newTicket')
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
        {...drop.props}
        className={cn('p-0 *:data-[slot=dialog-close]:z-20 sm:max-w-xl', drop.className)}
      >
        <form
          className="max-h-[calc(100dvh-2rem)] space-y-4 overflow-y-auto p-4"
          style={{ scrollPaddingTop: caretRoom.top, scrollPaddingBottom: caretRoom.bottom }}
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
            <DialogDescription>
              {parent ? (
                <Trans
                  i18nKey="newTicket.laneDescription"
                  values={{ title: parent.title }}
                  components={{ parent: <span className="text-foreground" /> }}
                />
              ) : (
                t('newTicket.description')
              )}
            </DialogDescription>
          </DialogHeader>
          {several && (
            <div className="space-y-2">
              <Label htmlFor="ticket-project">{t('projectSwitcher.project')}</Label>
              <ProjectField
                id="ticket-project"
                projects={projects}
                value={projectId}
                // Kept until the ticket is made: the draft goes on in the project chosen for it.
                onChange={setChosen}
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="t">{t('newTicket.title')}</Label>
            <Input id="t" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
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
              onChange={setBody}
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
              onChange={setTasks}
              text={taskText}
              onTextChange={setTaskText}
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
                      onChange={setStage}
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
                  onValueChange={(v) => {
                    setPicked(v as string)
                  }}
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
                <AssigneeSelect id="assignee" value={assignee} onChange={setAssignee} />
              </div>
            )}
            <div className={cn('space-y-2', stacked && 'sm:row-span-2')}>
              <Label htmlFor="tags">{t('newTicket.tags')}</Label>
              <TagsInput
                id="tags"
                value={tags}
                onChange={setTags}
                text={tagText}
                onTextChange={setTagText}
                placeholder={t('newTicket.tagsPlaceholder')}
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
                  onChange={setWorkflow}
                  size="default"
                  className="w-full min-w-0"
                />
              </div>
            )}
          </div>
          {parent && (parent.branch || parent.baseBranch) && (
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="newTicket.branchesOff"
                values={{ branch: parent.branch || parent.baseBranch }}
                components={{ branch: <span className="font-mono" /> }}
              />
            </p>
          )}
          <DialogFooter className="sticky -bottom-4 z-10 bg-popover bg-linear-to-b from-muted/50 to-muted/50">
            <Button type="submit" disabled={create.isPending || files.uploading || !ready || tagsOver}>
              {files.uploading ? t('newTicket.uploading') : t('newTicket.create')}
            </Button>
          </DialogFooter>
        </form>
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

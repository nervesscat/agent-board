import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { BranchSelect } from '#/components/BranchSelect'
import { BrowseButton } from '#/components/FolderPicker'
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
import { PathInput } from '#/components/PathInput'
import { SubmitButton } from '#/components/SubmitButton'
import { Button } from '#/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { del, errorMessage, patch, post, type Repo } from '#/lib/api'
import { folderName } from '#/lib/folderPick'
import { useProjects } from '#/lib/project'

const NEW = '__new__'

/** Add a repo (repo undefined) or edit one: its project, name, checkout and base branch. */
export function RepoDialog({
  open,
  onOpenChange,
  repo,
  defaultProjectId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  repo?: Repo
  defaultProjectId?: number
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { data: projects } = useProjects()
  const [projectId, setProjectId] = useState('')
  const [projectName, setProjectName] = useState('')
  const [name, setName] = useState('')
  const [repoPath, setRepoPath] = useState('')
  const [baseBranch, setBaseBranch] = useState('main')
  /** The last one was saved: the next one starts empty. */
  const saved = useRef(false)
  useEffect(() => {
    if (!open) return
    // What was typed for a new one is still there after the window was closed, as in New ticket and New project.
    if (!repo && !saved.current && (projectName || name || repoPath)) return
    saved.current = false
    setProjectId(String(repo?.projectId ?? defaultProjectId ?? projects?.[0]?.id ?? NEW))
    setProjectName('')
    setName(repo?.name ?? '')
    setRepoPath(repo?.repoPath ?? '')
    setBaseBranch(repo?.baseBranch ?? 'main')
    // Only when the dialog opens: the project list arriving later must not reset what was typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, repo])
  // What the server refused, said where it is put right: what it says about the folder under its path, anything
  // else above the buttons. A change to the form takes it away.
  const [refused, setRefused] = useState('')
  useEffect(() => setRefused(''), [open, projectId, projectName, name, repoPath, baseBranch])
  const aboutPath = repoPath.trim() !== '' && refused.includes(repoPath.trim())
  const isNew = projectId === NEW || !projects?.length
  const unchanged =
    repo !== undefined &&
    projectId === String(repo.projectId) &&
    name === repo.name &&
    repoPath === repo.repoPath &&
    baseBranch === repo.baseBranch
  const done = () => {
    saved.current = true
    qc.invalidateQueries({ queryKey: ['repos'] })
    qc.invalidateQueries({ queryKey: ['projects'] })
    qc.invalidateQueries({ queryKey: ['project'] })
    onOpenChange(false)
  }
  const save = useMutation({
    mutationFn: () => {
      const target = isNew ? { projectName } : { projectId: Number(projectId) }
      if (!repo) return post<Repo>('/api/repos', { ...target, name, repoPath, baseBranch })
      // Moving to a new project: create it first, then move the repo into it.
      const project = isNew ? post<{ id: number }>('/api/projects', { name: projectName }) : null
      return (project ?? Promise.resolve({ id: Number(projectId) })).then((p) =>
        patch<Repo>(`/api/repos/${repo.id}`, { projectId: p.id, name, repoPath, baseBranch }),
      )
    },
    onSuccess: done,
    onError: (err) => setRefused(errorMessage(err)),
  })
  const remove = useMutation({
    mutationFn: () => del(`/api/repos/${repo!.id}`),
    onSuccess: done,
    onError: (err) => toast.error(errorMessage(err)),
  })
  const projectItems = Object.fromEntries([
    ...(projects ?? []).map((p) => [String(p.id), p.name]),
    [NEW, t('repoDialog.newProject')],
  ])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            setRefused('')
            save.mutate()
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>
              {repo ? t('repoDialog.editTitle', { name: repo.name }) : t('repoDialog.add')}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="project">{t('repoDialog.project')}</Label>
            {projects?.length ? (
              <Select value={projectId} onValueChange={(v) => setProjectId(v as string)} items={projectItems}>
                <SelectTrigger id="project" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={NEW}>{t('repoDialog.newProject')}</SelectItem>
                </SelectContent>
              </Select>
            ) : null}
            {isNew && (
              <Input
                id="project-name"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={t('repoDialog.projectName')}
                required
              />
            )}
            {repo && !isNew && Number(projectId) !== repo.projectId && (
              <p className="text-xs text-muted-foreground">{t('repoDialog.moves')}</p>
            )}
          </div>
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="path">{t('repoDialog.path')}</Label>
              <InfoTip
                label={t('infoTip.about', { name: t('repoDialog.path') })}
                text={t('repoDialog.description')}
              />
            </div>
            <div className="flex gap-2">
              <PathInput
                id="path"
                // The project is known already: the path is what a new one is about.
                autoFocus={!repo && !isNew}
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                placeholder={t('repoDialog.pathPlaceholder')}
                required
                aria-invalid={aboutPath || undefined}
                aria-describedby={aboutPath ? 'path-error' : undefined}
              />
              <BrowseButton
                mode="checkout"
                start={repoPath}
                onPick={(picked) => {
                  setRepoPath(picked)
                  // The name comes from the folder only when the human has not typed one.
                  setName((current) => current.trim() || folderName(picked))
                }}
              />
            </div>
            {aboutPath && (
              <div id="path-error" role="alert" className="text-xs [overflow-wrap:anywhere]">
                <p className="text-destructive">{refused}</p>
                <p className="text-muted-foreground">{t('repoDialog.pickCheckout')}</p>
              </div>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="name">{t('repoDialog.name')}</Label>
              <Input
                id="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('repoDialog.namePlaceholder')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="base">{t('repoDialog.baseBranch')}</Label>
              <BranchSelect
                id="base"
                value={baseBranch}
                onChange={setBaseBranch}
                repoId={repo && repoPath === repo.repoPath ? repo.id : undefined}
                repoPath={repoPath}
              />
            </div>
          </div>
          {refused && !aboutPath && (
            <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
              {refused}
            </p>
          )}
          <DialogFooter className="sm:items-center">
            {repo && (
              <AlertDialog>
                <AlertDialogTrigger
                  render={<Button type="button" variant="ghost" className="mr-auto text-destructive" />}
                >
                  {t('repoDialog.removeRepo')}
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('repoDialog.removeTitle', { name: repo.name })}</AlertDialogTitle>
                    <AlertDialogDescription>{t('repoDialog.removeDescription')}</AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
                      {t('repoDialog.remove')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
            <SubmitButton
              missing={[
                isNew && !projectName.trim() && { label: t('repoDialog.projectName'), field: 'project-name' },
                !repoPath.trim() && { label: t('repoDialog.path'), field: 'path' },
              ]}
              disabled={save.isPending || unchanged}
            >
              {save.isPending ? t('repoDialog.saving') : repo ? t('repoDialog.save') : t('repoDialog.add')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

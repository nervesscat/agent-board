import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { KindPicker } from '#/components/KindPicker'
import { ProjectChooser } from '#/components/ProjectChooser'
import { MODULES } from '#/components/ProjectSidebar'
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
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import { del, errorMessage, patch, post, type Project, type ProjectRow } from '#/lib/api'
import { type Kind, DEFAULT_KINDS, principalOf } from '#/lib/kinds'
import { isCombined } from '#/lib/combined'
import { moduleOf } from '#/lib/lastModule'
import { rememberScope, scopeOfChoice, useProjectChoice, useProjects } from '#/lib/project'
import { useOpeningName } from '#/lib/projectFrame'
import { type Scope, formatScope, onlyProject, parseScope, projectsIn } from '#/lib/scope'
import { type NavPage, showsPage } from '#/lib/scopePages'
import { projectTabSearch, validateSettingsSearch } from '#/lib/settingsTabs'
import { NEW_START } from '#/lib/trail'
import { useHydrated } from '#/lib/useHydrated'

/**
 * The projects everything below the top bar is about: one, several or all. Another choice keeps the page: the
 * PR queue of one goes to the PR queue of the others, Home stays Home. A page none of them has in its menu
 * gives way to the Overview.
 */
export function ProjectSwitcher() {
  const { data: projects } = useProjects()
  const { pathname } = useLocation()
  // On the Settings page's project tab the project is the address's.
  const search = validateSettingsSearch(useSearch({ strict: false }) as Record<string, unknown>)
  const onProjectTab = pathname === '/settings' && search.tab === 'project' && search.project !== undefined
  // Connect an agent and the Settings page keep what the browser last picked.
  const choice = useProjectChoice()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [managing, setManaging] = useState(false)
  // Read after mount: /api/projects can answer before React has hydrated this page, and a name drawn
  // from it would not match the server's "Select a project".
  const hydrated = useHydrated()
  const opening = useOpeningName()
  // Where the page does not use the project (Connect, the Settings page's Board tab) a new one is only
  // selected: the page stays, and its back button goes to the new project's Overview.
  const stays = !onProjectTab && (pathname === '/agents' || pathname === '/settings')
  // Home stays Home: its address names what is picked, and the choice is remembered.
  const onHome = pathname === '/'
  // The page the ticks of one opening of the list started from: one that a choice on the way does not have
  // gives way to the Overview, and the next choice may have it again.
  const from = useRef<NavPage>('nav.overview')
  /** `step`: which tick of one opening of the list this is; 0 for a choice made in one click. */
  const go = (scope: Scope, step = 0) => {
    rememberScope(scope)
    if (stays) return
    // A run of ticks is one entry, so one Back undoes them together.
    const replace = step > 1
    const one = onlyProject(scope)
    if (onProjectTab && one !== undefined) {
      void navigate({ to: '/settings', search: projectTabSearch(one), replace, state: NEW_START })
      return
    }
    if (onHome || onProjectTab) {
      const project = one ?? formatScope(scope)
      void navigate({
        to: '/',
        search: { project },
        hash: onHome || undefined,
        replace: replace || (onHome && !step),
        state: NEW_START,
      })
      return
    }
    if (step <= 1) from.current = moduleOf(pathname)?.page ?? 'nav.overview'
    const picked = projectsIn(scope, projects ?? [])
    // A project just made is not in the list yet: it has the page unless it says otherwise.
    const has = !picked.length || picked.some((p) => showsPage(p, from.current))
    void navigate({
      to: MODULES[has ? from.current : 'nav.overview'],
      params: { id: formatScope(scope) },
      replace,
      state: NEW_START,
    })
  }
  return (
    <>
      <ProjectChooser
        projects={hydrated ? projects : undefined}
        scope={scopeOfChoice(choice)}
        settled={hydrated && choice.kind !== 'pending'}
        // On a ticket opened from the list of several, the choice is theirs, not the ticket's own project.
        opening={hydrated && choice.kind !== 'project' ? undefined : opening}
        onPick={go}
        onNew={() => setCreating(true)}
        onManage={() => setManaging(true)}
      />
      <NewProject
        open={creating}
        onOpenChange={setCreating}
        onCreated={(p) => go({ kind: 'some', ids: [p.id] })}
      />
      <ManageProjects
        open={managing}
        onOpenChange={setManaging}
        projects={projects ?? []}
        onDeleted={(p) => {
          // The lists of several projects are read again without it.
          void queryClient.invalidateQueries({
            predicate: ({ queryKey }) => typeof queryKey[1] === 'string' && isCombined(queryKey[1]),
          })
          // The address names it alone (a ticket of it, with others picked, too). Of several, it leaves the list.
          const own = onlyProject(parseScope(moduleOf(pathname)?.project))
          if (own === p.id || (choice.kind === 'project' && choice.id === String(p.id)))
            void navigate({ to: '/', state: NEW_START })
        }}
      />
    </>
  )
}

export function NewProject({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (p: Project) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [kinds, setKinds] = useState<Kind[]>([...DEFAULT_KINDS])
  const [lead, setLead] = useState<Kind | null>(null)
  const create = useMutation({
    mutationFn: () =>
      post<Project>('/api/projects', { name, kinds, principalKind: principalOf(kinds, lead) }),
    onSuccess: async (p) => {
      // The list holds the new project before anything navigates to it: a page that checks the address's
      // project against the list (Settings) would take it for a project that is gone.
      await qc.invalidateQueries({ queryKey: ['projects'] })
      onOpenChange(false)
      setName('')
      setKinds([...DEFAULT_KINDS])
      setLead(null)
      onCreated(p)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            create.mutate()
          }}
        >
          <DialogHeader>
            <DialogTitle>{t('projectSwitcher.newTitle')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="new-project-name">{t('projectSwitcher.name')}</Label>
            <Input
              id="new-project-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </div>
          <KindPicker
            value={kinds}
            onChange={setKinds}
            principal={principalOf(kinds, lead)}
            onPrincipalChange={setLead}
          />
          <DialogFooter>
            <SubmitButton
              missing={[!name.trim() && { label: t('projectSwitcher.name'), field: 'new-project-name' }]}
              disabled={create.isPending || kinds.length === 0}
            >
              {create.isPending ? t('common.creating') : t('projectSwitcher.create')}
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Rename and delete projects in one place. Repos are added and moved on each project's Repositories page. */
function ManageProjects({
  open,
  onOpenChange,
  projects,
  onDeleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projects: ProjectRow[]
  onDeleted: (p: ProjectRow) => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('projectSwitcher.projects')}</DialogTitle>
        </DialogHeader>
        <ul className="max-h-[60vh] divide-y overflow-y-auto rounded-md border">
          {projects.map((p) => (
            <ProjectRowEditor key={p.id} p={p} onDeleted={() => onDeleted(p)} />
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  )
}

function ProjectRowEditor({ p, onDeleted }: { p: ProjectRow; onDeleted: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState(p.name)
  const changed = name.trim() !== '' && name !== p.name
  const field = useRef<HTMLInputElement>(null)
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['projects'] })
    qc.invalidateQueries({ queryKey: ['project', String(p.id)] })
  }
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const rename = useMutation({
    mutationFn: () => patch(`/api/projects/${p.id}`, { name }),
    onSuccess: () => {
      refresh()
      toast.success(t('projectSwitcher.renamed', { name }))
    },
    onError,
  })
  const remove = useMutation({
    mutationFn: () => del(`/api/projects/${p.id}`),
    onSuccess: () => {
      refresh()
      qc.invalidateQueries({ queryKey: ['repos'] })
      onDeleted()
    },
    onError,
  })
  const repos = t('projectSwitcher.repos', { count: p.repos.length })
  const tickets = t('projectSwitcher.tickets', { count: p.counts.tickets })
  const openPrs = t('projectSwitcher.openPrs', { count: p.counts.openPrs })

  return (
    <li className="p-3">
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (!changed) return
          // The button goes once the name is saved: the focus is back on the field by then.
          field.current?.focus()
          rename.mutate()
        }}
      >
        <Input
          ref={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-8"
          id={`project-name-${p.id}`}
          aria-label={t('projectSwitcher.nameOf', { name: p.name })}
          required
        />
        {/* Not in every row of the list: only where there is something to rename. */}
        {changed && (
          <SubmitButton
            size="sm"
            variant="outline"
            missing={[!name.trim() && { label: t('projectSwitcher.name'), field: `project-name-${p.id}` }]}
            disabled={rename.isPending}
          >
            {rename.isPending ? t('postTools.saving') : t('projectSwitcher.rename')}
          </SubmitButton>
        )}
        <AlertDialog>
          <Tip content={t('projectSwitcher.deleteName', { name: p.name })}>
            <AlertDialogTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('projectSwitcher.deleteName', { name: p.name })}
                />
              }
            >
              <TrashIcon />
            </AlertDialogTrigger>
          </Tip>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('projectSwitcher.deleteTitle', { name: p.name })}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('projectSwitcher.deleteText', { repos, tickets, openPrs })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>
                {t('projectSwitcher.delete')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </form>
    </li>
  )
}

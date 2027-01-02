import { createFileRoute, useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { BackToModule } from '#/components/BackToModule'
import { BoardSettings } from '#/components/BoardSettings'
import { SettingsLoading } from '#/components/Loading'
import { PAGE_TITLE } from '#/components/PageTitle'
import { ProjectSettings } from '#/components/ProjectSettings'
import { SectionList, SectionPicker, useSections } from '#/components/SectionIndex'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#/components/ui/tabs'
import { rememberCurrentProject, useCurrentProjectId, useProjects } from '#/lib/project'
import { whenArrived } from '#/lib/remembered'
import {
  type SettingsTab,
  projectTabSearch,
  resolveSettings,
  tabOwning,
  validateSettingsSearch,
} from '#/lib/settingsTabs'
import { useShowSection } from '#/lib/shownSection'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/settings')({
  validateSearch: validateSettingsSearch,
  component: Settings,
})

/**
 * The one Settings page: the board's own settings, and (when there is a current project: the one in
 * the address, else the one this browser was last in) that project's, each in a tab. The tab is in the
 * address, and so is the project of the project tab.
 */
function Settings() {
  const { t } = useTranslation()
  const search = Route.useSearch()
  const navigate = useNavigate()
  const router = useRouter()
  const hash = useLocation({ select: (l) => l.hash })
  const { data: projects, isPending, isError } = useProjects()
  // The remembered project is the browser's: read after mount, so the first render matches the server's.
  const hydrated = useHydrated()
  // A list that failed to load says nothing about which projects there are: the address is left as it is
  // (not corrected as if the project were gone), and the Board tab shows until a retry brings the list.
  const failed = isError && projects === undefined
  const ready = hydrated && !isPending && !failed
  const list = projects ?? []
  // Follows the project selector: choosing another project on the Board tab changes this one.
  const current = useCurrentProjectId(list.map((p) => p.id))
  const resolved = ready
    ? resolveSettings(
        search,
        hash,
        Number(current) || undefined,
        list.map((p) => p.id),
      )
    : null
  const project = list.find((p) => p.id === resolved?.project)
  // Until the projects are known the board's tab shows, unless the address asks for the project's. The
  // first render goes by the search alone (the server never sees the #hash); the hash counts after mount.
  const tab: SettingsTab | null = resolved
    ? resolved.tab
    : !failed && (search.tab === 'project' || (hydrated && tabOwning(hash) === 'project'))
      ? null
      : 'board'
  const correct = resolved?.correct
  const dropHash = resolved?.dropHash === true
  // The project's folders moved to their own page of its menu: an old #folders link goes there.
  const foldersProject = ready && hash === 'folders' ? resolved?.project : null
  useEffect(() => {
    if (foldersProject != null)
      void navigate({ to: '/projects/$id/folders', params: { id: String(foldersProject) }, replace: true })
  }, [foldersProject, navigate])
  // The project the address names is the browser's current one from now on: the Board tab, whose address
  // names none, keeps offering it.
  const named = resolved?.project != null && search.project === resolved.project ? resolved.project : null
  useEffect(() => {
    if (named !== null) rememberCurrentProject(named)
  }, [named])
  // An address that says what is not so (a project that is gone, a section of the other tab) is put right,
  // keeping its #section (unless that is a section of a project the address names that is gone).
  useEffect(() => {
    if (!correct) return
    return whenArrived(router, () => {
      void navigate({
        to: '/settings',
        search: correct,
        hash: dropHash ? undefined : hash || undefined,
        replace: true,
      })
    })
  }, [correct, dropHash, hash, navigate, router])
  // Up to ten sections in five screens: the list of them goes straight to one.
  const page = useRef<HTMLDivElement>(null)
  const { goneTo, ...seen } = useSections(page)
  useShowSection(seen.sections.find((s) => s.id === goneTo)?.title)
  const index = {
    ...seen,
    onPick: (id: string) => void navigate({ to: '/settings', search: true, hash: id }),
  }
  return (
    <div className="flex items-start gap-10">
      <div ref={page} className="w-full max-w-3xl min-w-0 space-y-6">
        <div className="space-y-2">
          <BackToModule />
          <h1 className={PAGE_TITLE}>{t('settings.title')}</h1>
        </div>
        <Tabs
          value={tab ?? 'board'}
          onValueChange={(value) => {
            if (value === 'project' && project)
              void navigate({ to: '/settings', search: projectTabSearch(project.id) })
            else if (value === 'board') void navigate({ to: '/settings', search: {} })
          }}
        >
          <TabsList aria-label={t('settings.tabs.label')} activateOnFocus className="max-w-full">
            <TabsTrigger value="board">{t('settings.tabs.board')}</TabsTrigger>
            {project && (
              <TabsTrigger
                value="project"
                // As wide as its words, not half of the list as the tabs are by default, and narrower only at the page's edge.
                className="min-w-0 flex-auto"
                aria-label={t('settings.tabs.projectLabel', { name: project.name })}
              >
                {t('settings.tabs.project')}
                {/* The name gives way: on a small phone the words before it take most of the row. */}
                <span className="max-w-40 min-w-0 truncate sm:max-w-64">{project.name}</span>
              </TabsTrigger>
            )}
          </TabsList>
          <SectionPicker {...index} className="mt-2 mb-4 lg:hidden" />
          {tab === 'board' && (
            <TabsContent value="board" className="lg:pt-4">
              <BoardSettings />
            </TabsContent>
          )}
          {/* The project's tab, before the board has said which project that is. */}
          {(tab === null || (tab === 'project' && !project)) && <SettingsLoading />}
          {tab === 'project' && project && (
            <TabsContent value="project" className="lg:pt-4">
              <ProjectSettings id={String(project.id)} />
            </TabsContent>
          )}
        </Tabs>
      </div>
      <SectionList {...index} className="sticky top-20 hidden min-w-0 flex-1 lg:block" />
    </div>
  )
}

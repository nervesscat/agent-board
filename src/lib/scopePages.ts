import { visibleNavPages } from './kinds'
import { type AreaId, LAYOUT_ELEMENTS, type SavedLayout, hiddenPages, mergeLayout } from './layout'

/** A page of a project's menu, by its layout id (`nav.prs`). */
export type NavPage = AreaId<'nav'>

/** What the menu of a project goes by: its layout, and its kinds (the git side, or the folders). */
export interface PagesOf {
  layout?: SavedLayout | null
  kinds?: readonly string[] | null
}

/** Whether a project's menu has the page: neither its layout nor its kinds hide it. */
export const showsPage = (project: PagesOf, page: NavPage): boolean =>
  visibleNavPages([page], project.kinds).length > 0 && !hiddenPages(mergeLayout(project.layout)).has(page)

/** Every page of the menu, in the default order. */
export const NAV_PAGES = LAYOUT_ELEMENTS.flatMap((e) => (e.area === 'nav' ? [e.id as NavPage] : []))

/** The menu of several projects: every page one of them shows, in the default order. */
export const pagesOfAll = (projects: readonly PagesOf[]): NavPage[] =>
  NAV_PAGES.filter((page) => projects.some((p) => showsPage(p, page)))

/**
 * The projects a combined page is about: those whose menu has it (`shown`), and the ones it leaves out
 * because they hide it. When every one hides it (a link opened it) all are shown, as a hidden page of one
 * project opens by its link.
 */
export function projectsOnPage<T extends PagesOf>(
  projects: readonly T[],
  page: NavPage,
): { shown: T[]; leftOut: T[] } {
  const shown = projects.filter((p) => showsPage(p, page))
  return shown.length
    ? { shown, leftOut: projects.filter((p) => !shown.includes(p)) }
    : { shown: [...projects], leftOut: [] }
}

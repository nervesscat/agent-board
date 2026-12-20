import { LAYOUT_ELEMENTS, type AreaId } from '#/lib/layout'

import { retryReportGeneration } from './alerts/housekeeping'
import { refreshPrs } from './prs'

/**
 * What each hideable menu page's module runs in the background and raises as alerts. Every hideable
 * `nav.*` element of `LAYOUT_ELEMENTS` has one entry here: while a project hides the page, none of its
 * jobs runs and none of its alerts is raised (an entry with no background work says `jobs: []`). The
 * locked pages (Overview, Ongoing features) cannot be hidden, so they are not here. A test fails when
 * a hideable nav element is added to the layout without an entry, or a key is stale, and walks the
 * entries against the real code: hidden means neither its jobs nor its checks run; shown means both do.
 */

/** One background job a page's module starts by itself (never a person's explicit action on the page). */
export interface ModuleJob {
  name: string
  /** What the page's background work does for a project; it does nothing while the page is hidden. */
  run: (projectId: number) => unknown | Promise<unknown>
}

export interface ModuleWork {
  /** Background work of the page's module; `[]` when it has none. */
  jobs: readonly ModuleJob[]
  /** Alert type ids the page's module raises (the types whose `module` is this page's id). */
  checks: readonly string[]
}

type LockedNav = Extract<(typeof LAYOUT_ELEMENTS)[number], { area: 'nav'; locked: string }>['id']
/** The menu pages a project can hide: every nav element of the layout that is not locked. */
export type HideableNav = Exclude<AreaId<'nav'>, LockedNav>

export const MODULE_WORK: Record<HideableNav, ModuleWork> = {
  'nav.prs': {
    jobs: [{ name: 'refreshPrs', run: (projectId) => refreshPrs(projectId) }],
    checks: ['approved-not-merged', 'pr-checks-failed', 'ready-for-you', 'pr-waiting-on-you'],
  },
  'nav.roadmap': { jobs: [], checks: [] },
  'nav.previews': { jobs: [], checks: ['preview-restarted', 'preview-limit'] },
  'nav.gallery': { jobs: [], checks: [] },
  'nav.agents': { jobs: [], checks: [] },
  'nav.workflow': { jobs: [], checks: [] },
  'nav.daily': {
    // The report generation alert's Try again: the only automatic generation (the Generate button is a
    // person's explicit page action).
    jobs: [{ name: 'retryReportGeneration', run: (projectId) => retryReportGeneration(projectId) }],
    checks: ['report-due', 'report-generation-failed'],
  },
  'nav.cleanup': { jobs: [], checks: ['cleanup-ready'] },
  'nav.repositories': { jobs: [], checks: ['repo-skills-outdated', 'repo-without-skills'] },
  'nav.folders': { jobs: [], checks: [] },
  'nav.instructions': { jobs: [], checks: [] },
}

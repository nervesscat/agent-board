import { visibleNavPages } from '#/lib/kinds'
import { hiddenPages, mergeLayout, type AreaId, type SavedLayout } from '#/lib/layout'

import { getProject } from './projects'

/**
 * Whether a menu page's module is on for a project: its layout does not hide that page. One place
 * decides what a hidden page turns off: alerts of its module, its background work, what summaries,
 * the feed and the inbox say, and the MCP tools that do its work. A locked page (Overview, Ongoing
 * features) can never be hidden, so its module is always on. A page a person opens by its link still
 * works: the gate is for the board's own work and agents, not for an explicit page action.
 */
export function moduleOn(projectId: number, module: AreaId<'nav'>): boolean {
  const project = getProject(projectId)
  return layoutShowsModule(project.layout, module, project.kinds)
}

/**
 * `moduleOn` for a layout already in hand: no project read. With the project's `kinds`, a page its kinds hide (the
 * git side without software, the folders with it) is off too, as the menu hides it.
 */
export function layoutShowsModule(
  layout: SavedLayout | null | undefined,
  module: AreaId<'nav'>,
  kinds?: readonly string[] | null,
): boolean {
  if (kinds !== undefined && !visibleNavPages([module], kinds).length) return false
  return !hiddenPages(mergeLayout(layout)).has(module)
}

import type { APIRequestContext, Page } from '@playwright/test'

import type { Project } from '#/lib/api'
import { expect, ok, test } from './fixtures'

// A hydration mismatch: error #418 in production, "Hydration failed" or "did not match" in development.
const MISMATCH = /#418|Hydration failed|did not match the client/

/** Whether React has taken over the project's page (the part beside the sidebar). Runs in the browser. */
const pageHydrated = () => {
  const page = document.querySelector('section > div')
  return page !== null && Object.keys(page).some((key) => key.startsWith('__react'))
}

/**
 * Opens a page of the project with the project's answer there the moment it is asked for. The project's
 * layout hydrates and asks before the page inside it hydrates, so the page always hydrates with the project
 * known: on a fast board that order comes and goes with the machine's load. Answers what React reported.
 */
async function openWithProjectKnown(page: Page, human: APIRequestContext, id: number, path: string) {
  const mismatches: string[] = []
  page.on('pageerror', (error) => {
    if (MISMATCH.test(error.message)) mismatches.push(error.message)
  })
  page.on('console', (message) => {
    if (message.type() === 'error' && MISMATCH.test(message.text())) mismatches.push(message.text())
  })
  const project = await ok<Project>(human.get(`/api/projects/${id}`))
  await page.addInitScript(
    ({ path, body, hydrated }) => {
      const send = window.fetch
      const isHydrated = new Function(`return (${hydrated})()`) as () => boolean
      window.fetch = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input, window.location.href)
        if (url.pathname !== path || (init?.method ?? 'GET') !== 'GET') return send(input, init)
        // Whether the page was still the server's when the project was asked for first.
        document.documentElement.dataset.askedFirst ??= String(!isHydrated())
        const answer = new Response(body, { headers: { 'Content-Type': 'application/json' } })
        // Reading a real body takes a turn of the event loop, in which the page may hydrate.
        answer.text = () => Promise.resolve(body)
        return Promise.resolve(answer)
      }
    },
    { path: `/api/projects/${id}`, body: JSON.stringify(project), hydrated: pageHydrated.toString() },
  )
  await page.goto(`/projects/${id}/${path}`)
  await page.waitForFunction(pageHydrated)
  // The order this is about did happen: without it the page would pass whatever it draws.
  await expect(page.locator('html')).toHaveAttribute('data-asked-first', 'true')
  return mismatches
}

test('the Team page hydrates without a mismatch when the project is known first', async ({
  page,
  human,
  project,
}) => {
  const mismatches = await openWithProjectKnown(page, human, project.id, 'agents')
  await expect(page.getByRole('region', { name: 'Default agents' })).toBeVisible()
  expect(mismatches).toEqual([])
})

test('the Instructions page hydrates without a mismatch when the project is known first', async ({
  page,
  human,
  project,
}) => {
  await ok(human.patch(`/api/projects/${project.id}`, { data: { instructions: 'Read this first.' } }))
  const mismatches = await openWithProjectKnown(page, human, project.id, 'instructions')
  await expect(page.getByText('Read this first.').first()).toBeVisible()
  expect(mismatches).toEqual([])
})

for (const view of ['board', 'list', 'archive']) {
  test(`the ${view} of a project with no software kind hydrates without a mismatch when the project is known first`, async ({
    page,
    human,
    project,
  }) => {
    await ok(human.patch(`/api/projects/${project.id}`, { data: { kinds: ['video'] } }))
    const mismatches = await openWithProjectKnown(
      page,
      human,
      project.id,
      `features?view=${view === 'archive' ? 'archived' : view}`,
    )
    // The page is named by the project's kind once it is read.
    await expect(page.locator('section h1')).toHaveText('Ongoing videos')
    expect(mismatches).toEqual([])
  })
}

test('a tag in the address in another casing hydrates without a mismatch when the project is known first', async ({
  page,
  human,
  project,
}) => {
  await ok(human.patch(`/api/projects/${project.id}`, { data: { tagSuggestions: ['Shiny'] } }))
  const mismatches = await openWithProjectKnown(page, human, project.id, 'features?tag=shiny')
  // Shown as the project spells it.
  await expect(page.getByRole('combobox', { name: 'Filter by tag' })).toContainText('Shiny')
  expect(mismatches).toEqual([])
})

test('a ticket of a project with no software kind hydrates without a mismatch when the project is known first', async ({
  page,
  human,
  project,
  api,
}) => {
  await ok(human.patch(`/api/projects/${project.id}`, { data: { kinds: ['video'] } }))
  const t = await api.ticket({ title: 'Cut the trailer' })
  const mismatches = await openWithProjectKnown(page, human, project.id, `features/${t.id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Cut the trailer' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Ongoing videos')
  expect(mismatches).toEqual([])
})

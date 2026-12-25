import type { Locator, Page } from '@playwright/test'

import type { TicketFull } from '#/lib/api'

import { expect, ok, test } from './fixtures'

/* The widths between a phone and a desktop, and titles that cannot be broken at a space. */

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('on a tablet the header of Ongoing features stays in the window, New ticket beside its name', async ({
  page,
  project,
  api,
}) => {
  await api.ticket({ title: 'Seen from the sofa', status: 'in_progress' })
  for (const width of [768, 820, 912, 1024]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto(`/projects/${project.id}/features`)
    await expect(page.getByText('Seen from the sofa')).toBeVisible()
    const button = (await page.getByRole('button', { name: 'New ticket' }).boundingBox())!
    expect(button.x + button.width, `${width}`).toBeLessThanOrEqual(width)
    expect(await sideways(page), `${width}`).toBe(0)
  }
})

test('a title that is one long word, an address, wraps on the ticket, the List and the archive', async ({
  page,
  project,
  api,
  human,
}) => {
  const title = `https://example.com/${'orders/'.repeat(22)}list`
  const t = await api.ticket({ title, status: 'done' })
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(page.getByRole('heading', { level: 1 })).toContainText(title)
    expect(await sideways(page), `ticket at ${width}`).toBe(0)
    await page.goto(`/projects/${project.id}/features?view=list`)
    await expect(page.getByRole('link', { name: new RegExp(`#${t.id}`) })).toBeVisible()
    expect(await sideways(page), `list at ${width}`).toBe(0)
  }
  expect((await human.post(`/api/tickets/${t.id}/archive`)).ok()).toBe(true)
  await page.goto(`/projects/${project.id}/features?view=archived`)
  await expect(page.getByRole('link', { name: new RegExp(`#${t.id}`) })).toBeVisible()
  expect(await sideways(page), 'archive').toBe(0)
})

test('a title that ends in a path wraps in every list of tickets, and is not cut without a sign', async ({
  page,
  project,
  api,
}) => {
  const path = 'src/routes/projects.$id.features.$ticketId.tsx'
  await api.ticket({ title: `Fix the types in ${path}`, status: 'in_progress' })
  const places = ['', '/features?view=board', '/features?view=list', '/roadmap']
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const place of places) {
      await page.goto(`/projects/${project.id}${place}`)
      const title = page.locator('main').getByText(path).filter({ visible: true }).first()
      await expect(title).toBeVisible()
      // How far the letters go, and how far the boxes around them let them be seen.
      const beyond = await title.evaluate((el) => {
        const letters = document.createRange()
        letters.selectNodeContents(el)
        const right = Math.max(...[...letters.getClientRects()].map((r) => r.right))
        let seen = window.innerWidth
        for (let box: Element | null = el; box; box = box.parentElement)
          if (getComputedStyle(box).overflowX !== 'visible')
            seen = Math.min(seen, box.getBoundingClientRect().right)
        return right - seen
      })
      expect(beyond, `${place || 'Overview'} at ${width}`).toBeLessThanOrEqual(1)
    }
  }
})

test('on a phone the note of an answer has a line to itself, over the button', async ({
  page,
  project,
  api,
  agent,
}) => {
  const t = await api.ticket({ title: 'Asked on a phone', status: 'in_progress' })
  await ok(
    agent.post(`/api/tickets/${t.id}/decisions`, {
      data: { body: 'Which tea first?', options: [{ label: 'Green' }, { label: 'Black' }] },
    }),
  )
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  const card = page.getByRole('article').filter({ hasText: 'Which tea first?' })
  const note = (await card.getByRole('textbox', { name: 'Note for the agent' }).boundingBox())!
  const option = (await card.getByRole('radio', { name: 'Green' }).boundingBox())!
  const decide = (await card.getByRole('button', { name: 'Decide' }).boundingBox())!
  expect(Math.abs(note.width - option.width)).toBeLessThanOrEqual(1)
  expect(decide.y).toBeGreaterThanOrEqual(note.y + note.height)
  expect(Math.abs(decide.width - note.width)).toBeLessThanOrEqual(1)
})

/** The middle of a control's height, to tell which line it stands on. */
const middle = async (of: Locator) => {
  const box = (await of.boundingBox())!
  return Math.round(box.y + box.height / 2)
}

test.describe('on a phone, in Russian', () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: 'ru-RU' })

  test('a finished ticket keeps Delete beside its Archive button', async ({ page, project, api }) => {
    const t = await api.ticket({ title: 'Sorted the teas', status: 'done' })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    const archive = await middle(page.getByRole('button', { name: 'Архивировать' }))
    expect(await middle(page.getByRole('button', { name: 'Удалить тикет' }))).toBe(archive)
    expect(await middle(page.getByRole('combobox', { name: 'Сложность' }))).toBe(archive)
    expect(await sideways(page)).toBe(0)
  })
})

test.describe('on a phone, in German', () => {
  test.use({ viewport: { width: 390, height: 844 }, locale: 'de-DE' })

  test('a ticket’s own controls stay on one line, under a decision it waits for', async ({
    page,
    project,
    api,
    agent,
  }) => {
    const t = await api.ticket({ title: 'Which tea first?', status: 'in_progress' })
    await ok(
      agent.post(`/api/tickets/${t.id}/decisions`, {
        data: { body: 'Which tea first?', options: [{ label: 'Green' }, { label: 'Black' }] },
      }),
    )
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    await expect(page.getByRole('link', { name: 'Entscheidung nötig' })).toBeVisible()
    const stage = await middle(page.getByRole('combobox', { name: 'Stufe' }))
    expect(await middle(page.getByRole('combobox', { name: 'Komplexität' }))).toBe(stage)
    expect(await middle(page.getByRole('button', { name: 'Ticket löschen' }))).toBe(stage)
  })

  test('a hint too long for its field ends in a sign of it, and a text that wraps starts at the edge', async ({
    page,
    project,
    api,
  }) => {
    const t = await api.ticket({ title: 'Nothing written yet' })
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    const hint = page.getByRole('region', { name: 'Aufgaben' }).getByPlaceholder(/^Phase hinzufügen/)
    await expect(hint).toHaveCSS('text-overflow', 'ellipsis')
    const empty = page
      .getByRole('region', { name: 'Anweisungen' })
      .getByRole('button', { name: /^Noch keine/ })
    await expect(empty).toHaveCSS('text-align', /^(left|start)$/)
  })
})

test.describe('on a touch screen', () => {
  // A tablet: as wide as a small laptop, and no pointer to hover with.
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true })

  test('what a mouse finds by hovering is in sight: the buttons of a post, a reply, the instructions and a task', async ({
    page,
    project,
    human,
  }) => {
    const t = await ok<TicketFull>(
      human.post(`/api/projects/${project.id}/tickets`, {
        data: {
          title: 'Held in the hand',
          body: 'Tap to change me.',
          tasks: ['A step'],
          defaultPhases: false,
        },
      }),
    )
    const said = await ok<{ id: number }>(
      human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'A post of mine', progress: false } }),
    )
    await ok(
      human.post('/api/comments', {
        data: { parentType: 'update', parentId: said.id, body: 'A reply of mine' },
      }),
    )
    await page.goto(`/projects/${project.id}/features/${t.id}`)
    const post = page.getByRole('article').filter({ hasText: 'A post of mine' })
    await post.getByRole('button', { name: '1 reply' }).tap()
    const instructions = page.getByRole('region', { name: 'Instructions' })
    const task = page.getByRole('region', { name: 'Tasks' })
    // Its own opacity times that of all it is in.
    for (const button of [
      post.getByRole('button', { name: 'edit', exact: true }).first(),
      post.getByRole('button', { name: 'delete', exact: true }).first(),
      page.locator('[id^=reply-]').getByRole('button', { name: 'edit', exact: true }),
      instructions.getByRole('button', { name: 'attach' }),
      instructions.getByRole('button', { name: 'edit' }).last(),
      task.getByRole('button', { name: 'Remove A step' }),
    ])
      expect(
        await button.evaluate((el) => {
          let shown = 1
          for (let n: Element | null = el; n; n = n.parentElement) shown *= +getComputedStyle(n).opacity
          return shown
        }),
        await button.getAttribute('aria-label').then((label) => label ?? 'button'),
      ).toBe(1)
  })

  test('the example text of an empty editor stays inside its box: an agent’s instructions and notes', async ({
    page,
    project,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto(`/projects/${project.id}/agents`)
    await page.getByRole('button', { name: 'New agent', exact: true }).click()
    const editors = page.locator('.tiptap')
    await expect(editors).toHaveCount(2)
    // The text is drawn by the style sheet, so a copy of it says how tall it is.
    const spills = await editors.evaluateAll((boxes) =>
      boxes.map((box) => {
        const line = box.querySelector<HTMLElement>('p.is-editor-empty')!
        const style = getComputedStyle(line, '::before')
        const copy = document.createElement('div')
        copy.textContent = line.dataset.placeholder!
        copy.style.cssText = `position:absolute;width:${line.clientWidth}px;font:${style.font};line-height:${style.lineHeight}`
        document.body.append(copy)
        const bottom = line.getBoundingClientRect().top + copy.offsetHeight
        copy.remove()
        return Math.round(bottom - box.getBoundingClientRect().bottom)
      }),
    )
    for (const spill of spills) expect(spill).toBeLessThanOrEqual(0)
  })

  test('the buttons of a list in a project’s settings are wide enough for a fingertip', async ({
    page,
    project,
  }) => {
    await page.goto(`/settings?tab=project&project=${project.id}#default-phases`)
    const phases = page.locator('#default-phases')
    const buttons = phases.getByRole('listitem').first().getByRole('button')
    await expect(buttons).toHaveCount(3)
    const boxes = await Promise.all((await buttons.all()).map(async (b) => (await b.boundingBox())!))
    for (const box of boxes) expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(36)
    // Side by side, none over the next.
    expect(boxes[1]!.x).toBeGreaterThanOrEqual(boxes[0]!.x + boxes[0]!.width)
    expect(boxes[2]!.x).toBeGreaterThanOrEqual(boxes[1]!.x + boxes[1]!.width)
  })
})

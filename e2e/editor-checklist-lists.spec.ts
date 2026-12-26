import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/** What is under a checkbox stays as it is when another line of the text is edited, also on the second save. */
for (const [name, list, shown] of [
  [
    'a line break before code in a bullet under a checkbox',
    '- [ ] Deploy\n  - Run it  \n    `pnpm start`\n  - Check',
    'li li:has-text("Run it") > br + code',
  ],
  [
    'a line break before a link in a step under a checkbox',
    '- [ ] Deploy\n  1. Preview  \n     [link](https://example.com)\n  2. Check',
    'ol > li:has-text("Preview") > br + a',
  ],
  [
    'a bullet in a step of a list from 2 under a checkbox after a bullet',
    '- a\n- [ ] b\n\n  2. step two\n     - its bullet\n  3. step three',
    'ol[start="2"]:has(> li:nth-child(2)) > li:first-child > ul > li:has-text("its bullet")',
  ],
  [
    'a line break in a lettered line under a checkbox',
    '- [ ] Deploy\n  a. build\n  b. run the script\\\n     then wait\n- [ ] Next',
    'li:has-text("b. run the script") > br',
  ],
] as const) {
  test(`${name} stays when another line is edited`, async ({ page, project, api, human }) => {
    const ticket = await api.ticket({ title: 'Lists under a checkbox', body: `Intro\n\n${list}` })
    await page.goto(`/projects/${project.id}/features/${ticket.id}`)
    const instructions = page.getByRole('region', { name: 'Instructions' })
    await expect(instructions.locator(shown)).toHaveCount(1)
    let body = ''
    for (const intro of ['Intro x', 'Intro xx', 'Intro xxx']) {
      await instructions.getByRole('button', { name: 'edit' }).click()
      const text = instructions.getByRole('textbox', { name: 'Instructions' })
      await text.getByText(/^Intro/).click()
      await page.keyboard.press('End')
      await page.keyboard.type('x'.padStart(intro === 'Intro x' ? 2 : 1))
      await instructions.getByRole('button', { name: 'Save' }).click()
      await expect(text).toBeHidden()

      await expect(instructions.getByText(intro, { exact: true })).toBeVisible()
      await expect(instructions.locator(shown)).toHaveCount(1)
      const saved = (await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))).body
      // After the first save only the edited line changes.
      if (body) expect(saved).toBe(body.replace(/^Intro x*/, intro))
      body = saved
    }
  })
}

test('lettered lines under a checkbox stay on lines of their own when the text under them is edited', async ({
  page,
  project,
  api,
  human,
}) => {
  const list = '- [ ] Deploy\n  a. build\n  b. push\n  c. tag\n- [ ] Next'
  const ticket = await api.ticket({ title: 'Lettered lines under a checkbox', body: list })
  await page.goto(`/projects/${project.id}/features/${ticket.id}`)
  const instructions = page.getByRole('region', { name: 'Instructions' })
  await instructions.getByRole('button', { name: 'edit' }).click()
  const text = instructions.getByRole('textbox', { name: 'Instructions' })
  await text.getByText('Next', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')
  await instructions.getByRole('button', { name: 'Save' }).click()
  await expect(text).toBeHidden()
  expect((await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))).body).toBe(`${list}!`)
})

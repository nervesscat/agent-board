import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * A picture alone on its line in a numbered step, after the step's bullets, its quote or its text, belongs to the step. An
 * edit elsewhere in the instructions, and a second one, must not move it into the last bullet or the quote.
 */
for (const [name, step] of [
  ['bullets', '1. Open the page:\n   - click Save\n   - wait\n\n   ![shot](/favicon.svg)\n2. Next step'],
  ['quote', '1. Open the page:\n   > click Save\n\n   ![shot](/favicon.svg)\n2. Next step'],
  ['text', '1. Open the page:\n\n   ![shot](/favicon.svg)\n2. Next step'],
] as const) {
  test(`an edit at the start of the instructions keeps the picture of a step after its ${name}`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const ticket = await api.ticket({ title: 'Step picture', body: `Intro\n\n${step}` })
    await page.goto(`/projects/${project.id}/features/${ticket.id}`)
    const instructions = page.getByRole('region', { name: 'Instructions' })
    const text = instructions.getByRole('textbox', { name: 'Instructions' })
    // The picture's own paragraph, right in the step.
    const picture = instructions.locator('ol > li > p > img[alt="shot"]')
    await expect(picture).toHaveCount(1)

    let intro = 'Intro'
    for (const typed of [' one', ' two']) {
      await instructions.getByRole('button', { name: 'edit' }).click()
      await text.getByText(intro, { exact: true }).click()
      await page.keyboard.press('End')
      await page.keyboard.type(typed)
      await instructions.getByRole('button', { name: 'Save' }).click()
      await expect(text).toBeHidden()
      intro += typed

      const { body } = await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))
      expect(body).toBe(`${intro}\n\n${step}`)
      await expect(picture).toHaveCount(1)
    }
  })
}

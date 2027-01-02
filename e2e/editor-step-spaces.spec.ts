import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * A numbered list of one step with a non-breaking or a full-width space after its number, as pasted text has it. The
 * editor opens on such a text, and an edit elsewhere in it keeps the step.
 */
for (const [name, body, saved] of [
  ['a non-breaking space', 'The plan.\n\n1. Open the app\n\nEnd', 'The plan.\n\n1. Open the app\n\nEnd x'],
  ['a full-width space', '1.　手順\n\nEnd', '1. 手順\n\nEnd x'],
] as const) {
  test(`instructions with ${name} after a step's number open in the editor and keep the step`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const ticket = await api.ticket({ title: 'Step with a space', body })
    await page.goto(`/projects/${project.id}/features/${ticket.id}`)
    const instructions = page.getByRole('region', { name: 'Instructions' })
    await instructions.getByRole('button', { name: 'Edit' }).click()
    const text = instructions.getByRole('textbox', { name: 'Instructions' })
    await text.getByText('End', { exact: true }).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' x')
    await instructions.getByRole('button', { name: 'Save' }).click()
    await expect(text).toBeHidden()

    expect((await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))).body).toBe(saved)
  })
}

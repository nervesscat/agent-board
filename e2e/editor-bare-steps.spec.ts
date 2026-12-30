import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * A numbered step whose whole text markdown reads as a block with nothing in it (a number, a `#`, a link's address line),
 * or whose first word the editor's list reader takes for a list's marker (`No.`).
 * An edit elsewhere in the instructions must not take the step's text with it.
 */
for (const [name, body, saved] of [
  [
    'a number',
    'Expected totals\n\n1. 10.\n2. 42.\n3. seven\n\nEnd',
    'Expected totals\n\n1. 10.\n2. 42.\n3. seven\n\nEnd x',
  ],
  [
    'an address line',
    'Links\n\n1. [staging]: https://staging.example.com/app\n2. deploy\n\nEnd',
    'Links\n\n1. \\[staging\\]: [https://staging.example.com/app](https://staging.example.com/app)\n2. deploy\n\nEnd x',
  ],
  ['a hash', '1. #\n2. x\n\nEnd', '1. #\n2. x\n\nEnd x'],
  [
    'text that starts with a short word and a full stop',
    'Ask\n\n1. Dr. Smith signs it\n2. No. Not yet\n3. a) first\n\nEnd',
    'Ask\n\n1. Dr. Smith signs it\n2. No. Not yet\n3. a) first\n\nEnd x',
  ],
  [
    'text with a line of equals signs under the list',
    '1. Build it\n2. Ship it\n=====\n\nEnd',
    '1. Build it\n2. Ship it\n=====\n\nEnd x',
  ],
  [
    'text with a divider under the list',
    '1. Build it\n2. Ship it\n ---\nEnd',
    '1. Build it\n2. Ship it\n\n---\n\nEnd x',
  ],
] as const) {
  test(`an edit at the end of the instructions keeps a numbered step that is ${name}`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const ticket = await api.ticket({ title: 'Bare step', body })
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

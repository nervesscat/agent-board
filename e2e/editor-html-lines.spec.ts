import type { TicketFull } from '#/lib/api'
import { expect, ok, test } from './fixtures'

/**
 * A numbered step with a line that starts with a tag, as agents write placeholders (`<title>`). In a page the tag
 * could be read as HTML: an edit elsewhere in the text must not take the lines under the tag with it.
 */
for (const [name, list, kept] of [
  [
    'a bullet under a tag',
    '1. <title>\n   - at most 200 characters\n2. next',
    ['   - at most 200 characters', '2. next'],
  ],
  [
    'the words after a tag and the bullet under them',
    '1. <title> is\n   - at most 200 characters\n2. next',
    [' is\n   - at most 200 characters', '2. next'],
  ],
  ['a quote under a tag', '1. <title>\n   > see `docs`\n2. next', ['   > see `docs`', '2. next']],
  [
    'a bullet under a tag on the second line',
    '1. text\n   <title>\n   - a\n2. next',
    ['1. text', '   - a', '2. next'],
  ],
  [
    'a bullet under a tag in a paragraph of its own',
    '1. text\n\n   <title>\n   - a\n2. next',
    ['1. text', '   - a', '2. next'],
  ],
  ['a list under a tag that shows its text', '1. <details>\n   - a\n2. next', ['1.', '   - a', '2. next']],
  [
    'a list under a tag no page knows',
    '1. <branch-name>\n   - pushed first\n2. next',
    ['1.', '   - pushed first', '2. next'],
  ],
  [
    'the text under a comment',
    '1. a\n   <!-- note -->\n   b\n   - c\n2. next',
    ['1. a\n&lt;!-- note --&gt;\nb\n   - c\n2. next'],
  ],
  [
    'the bold and the link of a list under a tag in a bullet',
    '1. Set up\n   - Start it:\n     <branch>\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next',
    [
      '1. Set up\n   - Start it:\n',
      '\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next',
    ],
  ],
  [
    'the bold and the link of a list under a tag in a checkbox',
    '1. Set up\n   - [ ] Start it:\n     <branch>\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next',
    [
      '1. Set up\n   - [ ] Start it:\n',
      '\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next',
    ],
  ],
  [
    'the bold and the link of a list in a bullet that starts with a tag',
    '1. Set up\n   - <branch>\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next',
    ['1. Set up\n   - ', '\n     1. use **pnpm dev**, see [the guide](https://example.com/a_b)\n2. next'],
  ],
] as const) {
  test(`an edit at the end of the instructions keeps ${name} in a numbered step`, async ({
    page,
    project,
    api,
    human,
  }) => {
    const ticket = await api.ticket({ title: 'Tag in a step', body: `${list}\n\nEnd` })
    await page.goto(`/projects/${project.id}/features/${ticket.id}`)
    const instructions = page.getByRole('region', { name: 'Instructions' })
    await instructions.getByRole('button', { name: 'Edit' }).click()
    const text = instructions.getByRole('textbox', { name: 'Instructions' })
    await text.getByText('End', { exact: true }).click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' x')
    await instructions.getByRole('button', { name: 'Save' }).click()
    await expect(text).toBeHidden()

    const { body } = await ok<TicketFull>(human.get(`/api/tickets/${ticket.id}`))
    expect(body).toContain('\n\nEnd x')
    let at = 0
    for (const part of kept) {
      const found = body.indexOf(part, at)
      expect(found, `${part} in ${body}`).toBeGreaterThanOrEqual(at)
      at = found + part.length
    }
  })
}

import { expect, test } from './fixtures'

test('a checklist in a post has its box for a mark, and its words line up with the lists around it', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'Before you close it' })
  const long = 'the price is in the total, also when a voucher takes more than the whole order '
    .repeat(3)
    .trim()
  await human.post(`/api/tickets/${t.id}/updates`, {
    data: { body: `- [x] done\n- [ ] ${long}\n\nAnd:\n\n- the ribbon is red`, progress: false },
  })
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const post = page.getByRole('article')
  await expect(post.getByRole('checkbox')).toHaveCount(2)

  const marks = await post.locator('li').evaluateAll((all) =>
    all.map((li) => {
      const words = document.createRange()
      words.selectNodeContents(li)
      const lines = [...words.getClientRects()].filter((r) => r.width > 20)
      return {
        dot: getComputedStyle(li).listStyleType !== 'none',
        lefts: lines.map((r) => Math.round(r.left)),
      }
    }),
  )
  expect(marks.map((m) => m.dot)).toEqual([false, false, true])
  // The first line, the wrapped ones and the other list start at the same edge.
  const edge = marks[2]!.lefts[0]!
  expect(marks[1]!.lefts.length).toBeGreaterThan(1)
  for (const left of [...marks[0]!.lefts, ...marks[1]!.lefts])
    expect(Math.abs(left - edge)).toBeLessThanOrEqual(4)
})

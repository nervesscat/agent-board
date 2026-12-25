import { expect, ok, test } from './fixtures'

const CODE = 'pnpm install\npnpm test --run "the cart"'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

test('a block of code in a post is copied whole, as it was written', async ({ page, api, agent }) => {
  const t = await api.ticket({ title: 'Run this' })
  await ok(
    agent.post(`/api/tickets/${t.id}/updates`, {
      data: { body: `Run this:\n\n\`\`\`sh\n${CODE}\n\`\`\`\n\nand \`tell me\`.`, progress: false },
    }),
  )
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  const post = page.getByRole('article')
  const block = post.locator('pre')
  const copy = post.getByRole('button', { name: 'Copy', exact: true })
  // Out of the way until the pointer is on the code, and one per block: a word in a sentence has none.
  await expect(copy).toHaveCount(1)
  await expect(copy).toHaveCSS('opacity', '0')
  await block.hover()
  await expect(copy).toHaveCSS('opacity', '1')
  await copy.click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)

  // The keyboard gets there too.
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await page.mouse.move(0, 0)
  await page.keyboard.press('Shift+Tab')
  await expect(copy).toHaveCSS('opacity', '0')
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await expect(copy).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('the button is there without a pointer, and a tap copies the code', async ({ page, api, agent }) => {
    const t = await api.ticket({ title: 'Run this too' })
    await ok(
      agent.post(`/api/tickets/${t.id}/updates`, {
        data: { body: `\`\`\`\n${CODE}\n\`\`\``, progress: false },
      }),
    )
    await page.goto(`/projects/${t.projectId}/features/${t.id}`)
    const copy = page.getByRole('article').getByRole('button', { name: 'Copy', exact: true })
    await copy.scrollIntoViewIfNeeded()
    await expect(copy).toHaveCSS('opacity', '1')
    const box = (await copy.boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(32)
    await copy.tap()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)
  })
})

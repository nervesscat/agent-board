import { expect, test } from './fixtures'

test('a window that fades out takes no press: it lands on the page under it', async ({ page, project }) => {
  await page.goto(`/projects/${project.id}/repositories`)
  const dialog = page.getByRole('dialog', { name: 'New repository' })
  await expect(async () => {
    if (!(await dialog.count()))
      await page.getByRole('button', { name: 'New repository' }).click({ timeout: 1000 })
    await expect(dialog).toBeVisible({ timeout: 2000 })
  }).toPass()
  // What is under the pointer in the first moment of the way out, read in the page: a press from here comes later.
  const under = page.evaluate(
    () =>
      new Promise<boolean[]>((resolve) => {
        const popup = document.querySelector<HTMLElement>('[role="dialog"]')!
        const { left, top, width, height } = popup.getBoundingClientRect()
        const seen: boolean[] = []
        const look = () => {
          if (!popup.isConnected) return resolve(seen)
          if (popup.hasAttribute('data-closed')) {
            const at = document.elementFromPoint(left + width / 2, top + height / 2)
            seen.push(popup.contains(at) || at?.closest('.motion-backdrop') != null)
          }
          requestAnimationFrame(look)
        }
        look()
      }),
  )
  await page.keyboard.press('Escape')
  const covered = await under
  expect(covered.length).toBeGreaterThan(0)
  expect(covered).not.toContain(true)
})

import { expect, test } from './fixtures'

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

test('on a phone every field has letters of 16 px, which an iPhone does not zoom into', async ({
  page,
  project,
  api,
}) => {
  const t = await api.ticket({ title: 'Written on the way', status: 'in_progress' })
  const small = () =>
    page
      .locator(
        'input:visible:not([type=checkbox], [type=radio], [type=file]), textarea:visible, [contenteditable=true]:visible',
      )
      .evaluateAll((fields) =>
        fields
          .filter((f) => parseFloat(getComputedStyle(f).fontSize) < 16)
          .map((f) => f.getAttribute('aria-label') ?? f.id),
      )
  await page.goto(`/projects/${project.id}/features/${t.id}`)
  await expect(page.getByRole('textbox', { name: 'New post' })).toBeVisible()
  expect(await small()).toEqual([])
  await page.goto('/agents')
  await expect(page.getByLabel('Agent name', { exact: true })).toBeVisible()
  expect(await small()).toEqual([])
  await page.goto(`/projects/${project.id}/agents`)
  await page.getByRole('button', { name: 'New agent' }).click()
  const name = page.getByRole('textbox', { name: 'Name', exact: true })
  await expect(name).toBeVisible()
  expect(await small()).toEqual([])
  // A name like "builder" is kept as it is typed: no capital letter, no correction.
  await expect(name).toHaveAttribute('autocapitalize', 'none')
  await expect(name).toHaveAttribute('autocorrect', 'off')
  await expect(name).toHaveAttribute('spellcheck', 'false')
})

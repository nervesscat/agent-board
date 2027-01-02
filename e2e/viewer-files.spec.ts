import { expect, ok, test } from './fixtures'

/** Half a second of silence as a WAV file: every browser plays it. */
function silence(): Buffer {
  const samples = 4000
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + samples, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(8000, 24)
  head.writeUInt32LE(8000, 28)
  head.writeUInt16LE(1, 32)
  head.writeUInt16LE(8, 34)
  head.write('data', 36)
  head.writeUInt32LE(samples, 40)
  return Buffer.concat([head, Buffer.alloc(samples, 128)])
}

test('the viewer draws a Markdown file as text and a CSV as a table, plays a sound, and shows a log as it is', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'Files of every kind' })
  const attachmentIds: number[] = []
  for (const file of [
    {
      name: 'notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Release\n\n- first\n- **second**\n'),
    },
    { name: 'teas.csv', mimeType: 'text/csv', buffer: Buffer.from('name,price\n"Sencha, green",8.50\n') },
    { name: 'tone.wav', mimeType: 'audio/wav', buffer: silence() },
    { name: 'run.log', mimeType: 'text/plain', buffer: Buffer.from('\u001b[32m# not a heading\u001b[39m\n') },
  ])
    attachmentIds.push((await ok<{ id: number }>(human.post('/api/uploads', { multipart: { file } }))).id)
  await ok(human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'The files', attachmentIds } }))
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  await page.getByText('notes.md').click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByRole('heading', { name: 'Release' })).toBeVisible()
  await expect(viewer.getByRole('listitem')).toHaveText(['first', 'second'])

  await page.keyboard.press('ArrowRight')
  await expect(viewer.getByRole('columnheader')).toHaveText(['name', 'price'])
  await expect(viewer.getByRole('cell')).toHaveText(['Sencha, green', '8.50'])

  await page.keyboard.press('ArrowRight')
  const sound = viewer.locator('audio')
  await expect(sound).toBeVisible()
  await expect.poll(() => sound.evaluate((el: HTMLAudioElement) => el.readyState)).toBeGreaterThan(0)

  await page.keyboard.press('ArrowRight')
  // As a terminal showed it: its colour codes are no words of the log.
  await expect(viewer.getByText('# not a heading', { exact: true })).toBeVisible()
})

test('a long text in the viewer scrolls by key as it opens, and the arrows still go to the next file from it', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'A long log' })
  const attachmentIds: number[] = []
  for (const [name, mimeType, text] of [
    ['run.log', 'text/plain', Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')],
    ['notes.md', 'text/markdown', '# Release\n'],
  ] as const)
    attachmentIds.push(
      (
        await ok<{ id: number }>(
          human.post('/api/uploads', { multipart: { file: { name, mimeType, buffer: Buffer.from(text) } } }),
        )
      ).id,
    )
  await ok(human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'The files', attachmentIds } }))
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  await page.getByText('run.log').click()
  const text = page.getByRole('dialog').locator('pre')
  const top = () => text.evaluate((el) => el.scrollTop)
  await expect(text).toContainText('line 199')

  await page.keyboard.press('PageDown')
  await expect.poll(top).toBeGreaterThan(200)
  await page.keyboard.press('Home')
  await expect.poll(top).toBe(0)
  await page.keyboard.press('End')
  await expect
    .poll(() => text.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
    .toBeLessThan(2)

  await text.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('heading', { name: 'Release' })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(text).toContainText('line 199')
})

test('a picture the browser cannot draw is a file with its name, and an SVG without a size can be seen', async ({
  page,
  api,
  human,
}) => {
  const t = await api.ticket({ title: 'Files from elsewhere' })
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>'
  const attachmentIds: number[] = []
  for (const file of [
    { name: 'photo.heic', mimeType: 'image/heic', buffer: Buffer.from('ftypheic') },
    { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) },
    {
      name: 'preise.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Artikel;Preis\nGr\u00fcner Tee;8,50 \u0080\n', 'latin1'),
    },
  ])
    attachmentIds.push((await ok<{ id: number }>(human.post('/api/uploads', { multipart: { file } }))).id)
  await ok(human.post(`/api/tickets/${t.id}/updates`, { data: { body: 'The files', attachmentIds } }))
  await page.goto(`/projects/${t.projectId}/features/${t.id}`)
  await expect
    .poll(async () => (await page.getByRole('img', { name: 'logo.svg' }).boundingBox())?.width ?? 0)
    .toBeGreaterThan(150)

  await page.getByText('photo.heic').click()
  const viewer = page.getByRole('dialog')
  await expect(viewer.getByText('No preview for this file type.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer).toHaveCount(0)

  // A table as a spreadsheet on Windows saves it.
  await page.getByText('preise.csv').click()
  await expect(viewer.getByRole('cell')).toHaveText(['Gr\u00fcner Tee', '8,50 \u20ac'])
})

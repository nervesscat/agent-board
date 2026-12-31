import { afterEach, expect, it } from 'vitest'

import { shared } from '#/i18n'
import { failedReason, stoppedLine } from './runReason'

afterEach(async () => {
  await shared.changeLanguage('en')
})

it('says why a run stopped or failed in the language shown, and keeps a reason it does not know', async () => {
  const t = shared.t
  expect(stoppedLine('stopped by mara', t)).toBe('Stopped by mara')
  expect(stoppedLine('its ticket was closed', t)).toBe('Stopped: its ticket was closed')
  expect(failedReason('pnpm build failed (exit 2)', t)).toBe('pnpm build failed (exit 2)')
  await shared.changeLanguage('de')
  expect(stoppedLine('stopped when the board restarted', t)).toBe('Beim Neustart des Boards gestoppt')
  expect(failedReason('the server exited (exit 1)', t)).toBe('Hat sich selbst beendet (Exit 1)')
  expect(failedReason('the job exited (exit 3)', t)).toBe('Hat sich selbst beendet (Exit 3)')
  expect(failedReason('the server did not answer within 60s', t)).toBe('Keine Antwort nach 60 s')
})

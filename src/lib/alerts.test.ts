import { describe, expect, it } from 'vitest'

import { type AlertGroup, type AlertSeverity, alertsByGroup } from './alerts'

const alert = (id: string, group: AlertGroup, severity: AlertSeverity) => ({ id, group, severity })
const shown = (alerts: ReturnType<typeof alert>[]) =>
  alertsByGroup(alerts).map((g) => [g.group, g.alerts.map((a) => a.id).join(' ')])

describe('alerts under their groups', () => {
  it('come most serious first in a group, newest first among equals', () => {
    expect(
      shown([
        alert('pr', 'work', 'info'),
        alert('stalled', 'work', 'warning'),
        alert('lost', 'work', 'problem'),
        alert('digest', 'work', 'info'),
        alert('decision', 'work', 'warning'),
      ]),
    ).toEqual([['work', 'lost stalled decision pr digest']])
  })

  it('come with the group that holds the most serious one first, and equal groups in their own order', () => {
    expect(
      shown([
        alert('tidy', 'housekeeping', 'info'),
        alert('no skill', 'setup', 'warning'),
        alert('lost', 'work', 'problem'),
        alert('disk', 'machine', 'warning'),
      ]),
    ).toEqual([
      ['work', 'lost'],
      ['setup', 'no skill'],
      ['machine', 'disk'],
      ['housekeeping', 'tidy'],
    ])
  })

  it('leave out a group with nothing in it, and the list given as it was', () => {
    const given = [alert('info', 'work', 'info'), alert('problem', 'work', 'problem')]
    expect(shown(given)).toEqual([['work', 'problem info']])
    expect(given.map((a) => a.id)).toEqual(['info', 'problem'])
    expect(alertsByGroup([])).toEqual([])
  })
})

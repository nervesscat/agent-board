import { Box3, Group, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { CHARACTERS } from '#/lib/characters'
import { MODELS } from './models'
import { type Motion, SECONDS, pose } from './motion'

describe('the 3D characters', () => {
  it.each(CHARACTERS)('%s has two eyes on its front, and a body', (key) => {
    const { body, pupils } = MODELS[key]()
    body.updateMatrixWorld(true)
    const box = new Box3().setFromObject(body)
    expect(pupils).toHaveLength(2)
    for (const p of pupils) {
      const at = p.getWorldPosition(new Vector3())
      // On its surface: an eye that met nothing would sit at the origin.
      expect(at.z).toBeGreaterThan(0.1)
      expect(box.containsPoint(at)).toBe(true)
    }
  })

  it.each(Object.keys(SECONDS) as Motion[])('%s starts and ends as the picture shows it', (motion) => {
    const [g, turn] = [new Group(), new Group()]
    const upright = () => {
      expect(g.position.length()).toBeCloseTo(0, 1)
      expect(g.scale.distanceTo(new Vector3(1, 1, 1))).toBeCloseTo(0, 5)
      const front = new Vector3(0.3, 0.5, 1).applyEuler(turn.rotation)
      expect(front.distanceTo(new Vector3(0.3, 0.5, 1))).toBeCloseTo(0, 5)
    }
    pose(g, turn, motion, 0)
    upright()
    pose(g, turn, motion, 1)
    upright()
  })
})

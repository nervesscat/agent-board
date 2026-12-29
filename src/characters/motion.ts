import type { Group } from 'three'

/** How a character moves: once around, from its rest back to its rest. */
export type Motion =
  | 'flip'
  | 'roll'
  | 'hop'
  | 'spin'
  | 'wheel'
  | 'sway'
  | 'launch'
  | 'drift'
  | 'beat'
  | 'drive'

/** How long one time around takes, in seconds. */
export const SECONDS: Record<Motion, number> = {
  flip: 1,
  roll: 1.3,
  hop: 0.8,
  spin: 1.3,
  wheel: 1.6,
  sway: 1.4,
  launch: 1.5,
  drift: 1.8,
  beat: 1,
  drive: 1.4,
}

const TURN = Math.PI * 2
/** 0 to 1, slow at both ends. */
const ease = (t: number) => t * t * (3 - 2 * t)
/** 0 at both ends, 1 half-way, as something thrown up. */
const arc = (t: number) => 4 * t * (1 - t)
/** The part of `t` between `from` and `to`, as 0 to 1. */
const part = (t: number, from: number, to: number) => Math.max(0, Math.min(1, (t - from) / (to - from)))

/** The jump that three of them share: down, up, and down again on landing. */
function jump(g: Group, t: number, height: number) {
  const air = part(t, 0.18, 0.8)
  g.position.y += arc(air) * height
  const press = Math.sin(part(t, 0, 0.18) * Math.PI) * 0.14 + Math.sin(part(t, 0.8, 1) * Math.PI) * 0.12
  const stretch = arc(air) * 0.06
  g.scale.set(1 + press - stretch, 1 - press + stretch, 1 + press - stretch)
  return air
}

/** Puts `g`, whose origin is where the toy stands, at `t` (0 to 1) of its motion. `t` 0 is its rest. */
export function pose(g: Group, turn: Group, motion: Motion, t: number) {
  g.position.set(0, 0, 0)
  g.scale.set(1, 1, 1)
  turn.rotation.set(0, 0, 0)
  const wave = Math.sin(t * TURN)
  if (motion === 'flip') turn.rotation.z = -ease(jump(g, t, 0.8)) * TURN
  if (motion === 'hop') jump(g, t, 0.55)
  if (motion === 'roll') turn.rotation.x = ease(t) * TURN
  if (motion === 'spin') turn.rotation.y = ease(jump(g, t, 0.14)) * TURN
  if (motion === 'wheel') turn.rotation.z = -ease(t) * TURN
  if (motion === 'sway') turn.rotation.z = wave * 0.16
  if (motion === 'launch') {
    g.position.y = arc(ease(part(t, 0.25, 1))) * 1.1
    g.position.x = Math.sin(t * 90) * 0.025 * (1 - part(t, 0.2, 0.3))
  }
  if (motion === 'drift') {
    g.position.set(wave * 0.16, Math.sin(t * TURN * 2) * 0.06, 0)
    turn.rotation.y = wave * 0.35
  }
  if (motion === 'beat') {
    const s = 1 + (Math.sin(part(t, 0, 0.3) * Math.PI) + Math.sin(part(t, 0.3, 0.6) * Math.PI) * 0.6) * 0.14
    g.scale.set(s, s, s)
  }
  if (motion === 'drive') {
    g.position.x = wave * 0.32
    turn.rotation.z = Math.cos(t * TURN) * 0.05 - 0.05
    g.position.y = Math.abs(Math.sin(t * TURN * 3)) * 0.04
  }
}

/**
 * The decisions behind a pointer-anchored tooltip: which triggers follow the pointer, and where the
 * anchor point is. What base-ui does with that point (flipping to the other side when there is no room,
 * shifting to stay inside the window) is its collision handling, not this module's: the e2e tests in
 * e2e/tooltips.spec.ts check the bubble on screen.
 */
import { describe, expect, it } from 'vitest'

import {
  type Side,
  fitsSide,
  followsPointer,
  holdSide,
  openAt,
  pointerAnchor,
  ratchetY,
  WIDE_TRIGGER_PX,
} from './tooltipPlacement'

describe('followsPointer', () => {
  const hover = { pointerType: 'mouse', openedBy: 'hover' } as const

  it('starts at 200 CSS pixels: 199 is narrow, 200 is wide', () => {
    expect(WIDE_TRIGGER_PX).toBe(200)
    expect(followsPointer({ width: 199, ...hover })).toBe(false)
    expect(followsPointer({ width: 200, ...hover })).toBe(true)
  })

  it('follows on a mouse and on a pen', () => {
    expect(followsPointer({ width: 400, pointerType: 'mouse', openedBy: 'hover' })).toBe(true)
    expect(followsPointer({ width: 400, pointerType: 'pen', openedBy: 'hover' })).toBe(true)
  })

  it('never follows a touch, which has no hover to follow', () => {
    expect(followsPointer({ width: 400, pointerType: 'touch', openedBy: 'hover' })).toBe(false)
    expect(followsPointer({ width: 400, pointerType: 'touch', openedBy: 'other' })).toBe(false)
  })

  it('never follows keyboard focus, which has no pointer', () => {
    expect(followsPointer({ width: 400, pointerType: 'mouse', openedBy: 'focus' })).toBe(false)
    expect(followsPointer({ width: 400, pointerType: 'pen', openedBy: 'focus' })).toBe(false)
  })

  it('never follows an open that was neither a hover nor a focus', () => {
    expect(followsPointer({ width: 400, pointerType: 'mouse', openedBy: 'other' })).toBe(false)
  })
})

describe('pointerAnchor', () => {
  const rect = { left: 100, right: 400 }

  it('keeps the pointer x inside the element, at both ends', () => {
    const startY = 120
    expect(pointerAnchor({ rect, pointer: { x: 50, y: 300 }, startY, below: false }).x).toBe(100)
    expect(pointerAnchor({ rect, pointer: { x: 500, y: 300 }, startY, below: false }).x).toBe(400)
  })

  it('keeps the pointer x where it is inside the element', () => {
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 300 }, startY: 120, below: false }).x).toBe(250)
  })

  // Placed above the pointer (the bubble's default): the start holds while the pointer moves down.
  it('above: keeps y where the hover started when the pointer moves down', () => {
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 300 }, startY: 120, below: false }).y).toBe(120)
  })

  // The earlier expectation here was y = 120 for a pointer above the start (y 20): that kept the bubble
  // where it was when the pointer rose over it, so it covered the pointer. Above, y rises with the pointer.
  it('above: rises with the pointer when it moves up, so the bubble never covers it', () => {
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 20 }, startY: 120, below: false }).y).toBe(20)
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 104 }, startY: 120, below: false }).y).toBe(104)
  })

  // Placed below the pointer (base-ui flipped it, for want of room above): the mirror image. The bubble
  // follows the pointer down, so it stays below it; moving up, it keeps the start and stays below.
  it('below: follows the pointer when it moves down, so the bubble stays below it', () => {
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 300 }, startY: 120, below: true }).y).toBe(300)
  })

  it('below: keeps y where the hover started when the pointer moves up', () => {
    expect(pointerAnchor({ rect, pointer: { x: 250, y: 20 }, startY: 120, below: true }).y).toBe(120)
  })

  // The side held at open decides the rule for the whole hover: a bubble opened below keeps the below rule
  // as the pointer moves down and up, and one opened above keeps the above rule.
  it('a bubble opened below keeps the below rule for the whole hover', () => {
    const moves = [300, 20, 260, 120, 400]
    const ys = moves.map((y) => pointerAnchor({ rect, pointer: { x: 250, y }, startY: 120, below: true }).y)
    expect(ys).toEqual([300, 120, 260, 120, 400])
  })

  it('a bubble opened above keeps the above rule for the whole hover', () => {
    const moves = [300, 20, 260, 120, 400]
    const ys = moves.map((y) => pointerAnchor({ rect, pointer: { x: 250, y }, startY: 120, below: false }).y)
    expect(ys).toEqual([120, 20, 120, 120, 120])
  })
})

describe('the side a bubble is held on', () => {
  const vh = 700
  const h = 28
  /** The top and bottom of a bubble of `height` placed on `side` of an anchor, as base-ui draws it. */
  const placed = (side: 'top' | 'bottom', anchorY: number) =>
    side === 'top' ? [anchorY - 16 - h, anchorY - 16] : [anchorY + 16, anchorY + 16 + h]

  it('fits a side only with the gap and the window padding clear', () => {
    // Above: the bubble's top must clear the window's top by the padding (7), past the 16 px gap.
    expect(fitsSide('top', 51, h, vh)).toBe(true)
    expect(fitsSide('top', 50, h, vh)).toBe(false)
    // Below: its bottom must clear the window's bottom by the same padding.
    expect(fitsSide('bottom', 649, h, vh)).toBe(true)
    expect(fitsSide('bottom', 650, h, vh)).toBe(false)
  })

  it('opens on the side it fits from the pointer, where it is now: a flick above the start opens below', () => {
    expect(openAt({ start: 300, pointerY: 20, height: h, viewportHeight: vh })).toEqual({
      side: 'bottom',
      anchorY: 300,
    })
    expect(openAt({ start: 120, pointerY: 300, height: h, viewportHeight: vh })).toEqual({
      side: 'top',
      anchorY: 120,
    })
  })

  it('a bubble opened by focus, then entered by the pointer, anchors at the pointer by the same rule', () => {
    // The hover begins where the pointer enters: its start is the pointer's place.
    expect(openAt({ start: 530, pointerY: 530, height: h, viewportHeight: vh })).toEqual({
      side: 'top',
      anchorY: 530,
    })
  })

  it('a bubble above switches below once its top stops fitting, anchored at the pointer', () => {
    expect(holdSide({ held: 'top', reached: 120, pointerY: 260, height: h, viewportHeight: vh })).toEqual({
      held: 'top',
      reached: 120,
    })
    expect(holdSide({ held: 'top', reached: 120, pointerY: 40, height: h, viewportHeight: vh })).toEqual({
      held: 'bottom',
      reached: 40,
    })
  })

  it('a bubble below switches above when its bottom stops fitting, and the held side is the preferred one', () => {
    // Still below at the last y it fits.
    expect(holdSide({ held: 'bottom', reached: 640, pointerY: 649, height: h, viewportHeight: vh })).toEqual({
      held: 'bottom',
      reached: 649,
    })
    // Above from the move where it stops fitting.
    expect(holdSide({ held: 'bottom', reached: 640, pointerY: 650, height: h, viewportHeight: vh })).toEqual({
      held: 'top',
      reached: 650,
    })
  })

  it('can switch again in one hover: the side it switched to is held while it fits', () => {
    let state = { held: 'top' as Side, reached: 120 }
    const move = (pointerY: number) => {
      state = { ...state, ...holdSide({ ...state, pointerY, height: h, viewportHeight: vh }) }
      return { ...state }
    }
    expect(move(40)).toEqual({ held: 'bottom', reached: 40 })
    expect(move(300)).toEqual({ held: 'bottom', reached: 300 })
    // Back near the top: the bubble below stops fitting only when it can no longer sit below the pointer.
    expect(move(10)).toEqual({ held: 'bottom', reached: 300 })
  })

  it('stays inside the window after a switch, at both ends', () => {
    // A switch to below, at the top of the window: the bubble is drawn at 26 to 54.
    const low = holdSide({ held: 'top', reached: 120, pointerY: 10, height: h, viewportHeight: vh })
    expect(low.held).toBe('bottom')
    const [lowTop, lowBottom] = placed(low.held, low.reached)
    expect(lowTop).toBeGreaterThanOrEqual(0)
    expect(lowBottom).toBeLessThanOrEqual(vh)
    // A switch to above, at the bottom of the window: the bubble is drawn at 646 to 674.
    const high = holdSide({ held: 'bottom', reached: 600, pointerY: 690, height: h, viewportHeight: vh })
    expect(high.held).toBe('top')
    const [highTop, highBottom] = placed(high.held, high.reached)
    expect(highTop).toBeGreaterThanOrEqual(0)
    expect(highBottom).toBeLessThanOrEqual(vh)
  })

  it('keeps the held side when neither side fits, and lets base-ui shift the bubble', () => {
    const next = holdSide({ held: 'top', reached: 120, pointerY: 200, height: 700, viewportHeight: vh })
    expect(next).toEqual({ held: 'top', reached: 120 })
  })
})

describe('the ratchet', () => {
  it('a bubble above keeps the highest point the pointer reached: a rise then a fall keeps the risen y', () => {
    const rise = ratchetY(120, 20, 'top')
    expect(rise).toBe(20)
    // The pointer falls back, still above the start: the bubble stays at the risen y.
    expect(ratchetY(rise, 256, 'top')).toBe(20)
  })

  it('a bubble below keeps the lowest point the pointer reached', () => {
    const fall = ratchetY(120, 300, 'bottom')
    expect(fall).toBe(300)
    expect(ratchetY(fall, 200, 'bottom')).toBe(300)
  })
})

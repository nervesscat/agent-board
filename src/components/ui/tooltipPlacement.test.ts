/**
 * The decisions behind a pointer-anchored tooltip: which triggers follow the pointer, and where the
 * anchor point is. What base-ui does with that point (flipping to the other side when there is no room,
 * shifting to stay inside the window) is its collision handling, not this module's: the e2e tests in
 * e2e/tooltips.spec.ts check the bubble on screen.
 */
import { describe, expect, it } from 'vitest'

import { followsPointer, pointerAnchor, WIDE_TRIGGER_PX } from './tooltipPlacement'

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

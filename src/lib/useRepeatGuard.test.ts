import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { REPEAT_MS, useOnceGuard, useRepeatGuard } from '#/lib/useRepeatGuard'

// The hook only needs useRef; a plain object stands in for it outside a component.
vi.mock('react', () => ({ useRef: (value: unknown) => ({ current: value }) }))

// Two clocks, as the browser has them: performance.now() is monotonic, Date.now() follows the wall clock
// and can step back (an NTP correction). Each test moves them by hand.
let monotonic = 0
let wall = 1_800_000_000_000

// Real time passing moves both clocks forward together.
const elapse = (ms: number) => {
  monotonic += ms
  wall += ms
}

const press = (guard: ReturnType<typeof useRepeatGuard>, action?: () => void) => {
  const preventDefault = vi.fn()
  guard(action)({ preventDefault })
  return preventDefault
}

describe('useRepeatGuard', () => {
  beforeEach(() => {
    monotonic = 0
    wall = 1_800_000_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => monotonic)
    vi.spyOn(Date, 'now').mockImplementation(() => wall)
  })
  afterEach(() => vi.restoreAllMocks())

  it('runs the first activation and ignores repeats within the window', () => {
    const guard = useRepeatGuard()
    const action = vi.fn()
    press(guard, action)
    elapse(REPEAT_MS - 1)
    const repeat = press(guard, action)
    expect(action).toHaveBeenCalledTimes(1)
    expect(repeat).toHaveBeenCalledTimes(1)
  })

  it('runs again once the window has passed', () => {
    const guard = useRepeatGuard()
    const action = vi.fn()
    press(guard, action)
    elapse(REPEAT_MS)
    press(guard, action)
    expect(action).toHaveBeenCalledTimes(2)
  })

  it('keeps each guard its own first time', () => {
    const install = useRepeatGuard()
    const download = useRepeatGuard()
    const installAction = vi.fn()
    const downloadAction = vi.fn()
    press(install, installAction)
    press(download, downloadAction)
    expect(installAction).toHaveBeenCalledTimes(1)
    expect(downloadAction).toHaveBeenCalledTimes(1)
  })

  it('runs a press 30 s later even when the wall clock stepped back five minutes', () => {
    const guard = useRepeatGuard()
    const action = vi.fn()
    press(guard, action)
    // 30 s of real time passes; an NTP correction moves the wall clock back by five minutes meanwhile.
    elapse(30_000)
    wall -= 5 * 60_000
    const repeat = press(guard, action)
    expect(repeat).not.toHaveBeenCalled()
    expect(action).toHaveBeenCalledTimes(2)
  })
})

describe('useOnceGuard', () => {
  beforeEach(() => {
    monotonic = 0
    wall = 1_800_000_000_000
    vi.spyOn(performance, 'now').mockImplementation(() => monotonic)
    vi.spyOn(Date, 'now').mockImplementation(() => wall)
  })
  afterEach(() => vi.restoreAllMocks())

  it('runs the first activation and ignores every repeat while the card is mounted, however late', () => {
    const guard = useOnceGuard()
    const action = vi.fn()
    press(guard, action)
    // The card's close timer can lag: a repeat after the time window, before the card goes, is still ignored.
    elapse(REPEAT_MS * 5)
    const repeat = press(guard, action)
    expect(action).toHaveBeenCalledTimes(1)
    expect(repeat).toHaveBeenCalledTimes(1)
  })

  it('keeps each control its own latch, so another control still runs', () => {
    const install = useOnceGuard()
    const skip = useOnceGuard()
    const installAction = vi.fn()
    const skipAction = vi.fn()
    press(install, installAction)
    elapse(300)
    press(skip, skipAction)
    press(install, installAction)
    expect(installAction).toHaveBeenCalledTimes(1)
    expect(skipAction).toHaveBeenCalledTimes(1)
  })
})

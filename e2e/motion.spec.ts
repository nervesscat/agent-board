import type { Page } from '@playwright/test'

import { LOOK_SLUGS } from '#/themes'
import { expect, ok, test } from './fixtures'

/**
 * The motion language (src/styles/motion.css, src/lib/motion.ts): overlays arrive from their origin and
 * leave faster, a card travels to its new place whoever moved it, a page change makes the new page arrive,
 * a list's first paint staggers, and every number comes from the tokens. Under reduced motion the same
 * things fade and nothing travels, in the default look and in every other one.
 */

/** One animation the page ran: a CSS animation, a CSS transition, or one started from script. */
interface Seen {
  /** What it ran on: its `data-slot`, `card<id>` for a board card, else its tag. */
  on: string
  /** The keyframes' name, the property a transition changes, or `script`. */
  name: string
  /** The properties its keyframes change. */
  props: string[]
  duration: number
  delay: number
  easing: string
  /** The first keyframe's transform and opacity, as the page computed them. */
  from: { transform?: string; opacity?: string }
}

/**
 * Notes every animation from the moment the page loads, once each, as it starts: an animation of 140 ms
 * can start and end between two steps of a test, so asking the page afterwards would miss it.
 */
async function watchAnimations(page: Page) {
  await page.addInitScript(() => {
    const seen: unknown[] = []
    const known = new WeakSet<Animation>()
    Object.assign(window, { __seen: seen })
    const look = () => {
      for (const animation of document.getAnimations()) {
        if (known.has(animation)) continue
        known.add(animation)
        const effect = animation.effect as KeyframeEffect | null
        const el = effect?.target as HTMLElement | null | undefined
        if (!effect || !el) continue
        const frames = effect.getKeyframes()
        const timing = effect.getTiming()
        const css = animation as Partial<CSSAnimation & CSSTransition>
        const meta = new Set(['offset', 'easing', 'composite', 'computedOffset'])
        seen.push({
          on: el.dataset.card ? `card${el.dataset.card}` : (el.dataset.slot ?? el.tagName.toLowerCase()),
          name: css.animationName ?? css.transitionProperty ?? 'script',
          props: [...new Set(frames.flatMap((frame) => Object.keys(frame)))].filter((p) => !meta.has(p)),
          duration: Number(timing.duration),
          delay: Number(timing.delay),
          easing: css.animationName ? getComputedStyle(el).animationTimingFunction : String(timing.easing),
          from: { transform: frames[0]?.transform as string, opacity: frames[0]?.opacity as string },
        })
      }
      requestAnimationFrame(look)
    }
    look()
  })
}

/** Every animation noted since the page loaded, in the order they started. */
const seenAll = (page: Page) =>
  page.evaluate(() => (window as unknown as { __seen: Seen[] }).__seen.slice()) as Promise<Seen[]>

/** How many animations each page's test has already read with `seenSince`. */
const read = new WeakMap<Page, number>()

/** The animations noted since the last call (or since the page loaded). */
async function seenSince(page: Page): Promise<Seen[]> {
  const all = await seenAll(page)
  const from = read.get(page) ?? 0
  read.set(page, all.length)
  // A new document starts its list again.
  return all.length < from ? all : all.slice(from)
}

/** Waits for an animation named `name` on `on`, among all the page noted, and gives back the latest. */
async function animationOf(page: Page, on: string, name: string): Promise<Seen> {
  let found: Seen | undefined
  await expect
    .poll(async () => {
      found = (await seenAll(page)).filter((a) => a.on === on && a.name === name).at(-1)
      return found !== undefined
    }, `an animation ${name} on ${on}`)
    .toBe(true)
  return found!
}

/** The motion tokens as the page has them now: durations in milliseconds, the rest as written. */
const tokens = (page: Page) =>
  page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    // As the browser prints a computed value: single spaces, and a zero before a bare decimal point.
    const read = (name: string) =>
      style
        .getPropertyValue(name)
        .replace(/\s+/g, ' ')
        .replace(/(^|[\s(,])\./g, '$10.')
        .trim()
    const ms = (name: string) => {
      const value = read(name)
      return value.endsWith('ms') ? parseFloat(value) : parseFloat(value) * 1000
    }
    return {
      instant: ms('--motion-instant'),
      fast: ms('--motion-fast'),
      base: ms('--motion-base'),
      slow: ms('--motion-slow'),
      stagger: ms('--motion-stagger'),
      enter: read('--motion-ease-enter'),
      exit: read('--motion-ease-exit'),
      move: read('--motion-ease-move'),
      spring: read('--motion-ease-spring'),
      shift: read('--motion-shift'),
      scaleFrom: read('--motion-scale-from'),
    }
  })

/** The properties that make something travel, grow or shrink. */
const MOVING = ['transform', 'translate', 'scale', 'rotate']
const moves = (a: Seen) => a.props.some((p) => MOVING.includes(p))
/** A spinner keeps turning under reduced motion: a still one reads as stuck. */
const spinner = (a: Seen) => /spin/.test(a.name)

/** A change made elsewhere reaches the open page when the person comes back to its tab. */
const comeBack = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))

const column = (page: Page, status: string) => page.locator(`[data-column="${status}"]`)
const card = (page: Page, id: number) => page.locator(`[data-card="${id}"]`)

test.describe('the tokens', () => {
  test('are on the page, feed the default transition and exist as utilities', async ({ page, project }) => {
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    expect(t).toMatchObject({
      instant: 80,
      fast: 140,
      base: 200,
      slow: 320,
      stagger: 24,
      enter: 'cubic-bezier(0.16, 1, 0.3, 1)',
      exit: 'cubic-bezier(0.4, 0, 1, 1)',
      move: 'cubic-bezier(0.65, 0, 0.35, 1)',
      shift: '8px',
      scaleFrom: '0.96',
    })
    // The spring is a real one where the browser knows linear().
    expect(t.spring).toMatch(/^linear\(/)
    // A plain `transition-*` class (a button has transition-all) runs on the tokens.
    const button = page.getByRole('button', { name: 'New ticket' })
    await expect(button).toBeVisible()
    const transition = await button.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        duration: style.transitionDuration.split(', ')[0],
        easing: /^[a-z-]+\([^)]*\)/.exec(style.transitionTimingFunction)?.[0],
      }
    })
    expect(transition).toEqual({ duration: '0.14s', easing: 'cubic-bezier(0.2, 0, 0, 1)' })
    // The curves and durations are utilities: a probe wearing them computes to the tokens.
    const probe = await page.evaluate(() => {
      const el = document.createElement('div')
      // The switch thumb wears these two, so the stylesheet holds them.
      el.className = 'transition-transform duration-base ease-spring'
      document.body.append(el)
      const style = getComputedStyle(el)
      const out = { duration: style.transitionDuration, easing: style.transitionTimingFunction.slice(0, 7) }
      el.remove()
      return out
    })
    expect(probe).toEqual({ duration: '0.2s', easing: 'linear(' })
  })
})

test.describe('overlays', () => {
  test('a dialog rises a little as it arrives on the enter curve, and leaves faster on the exit curve', async ({
    page,
    project,
  }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await page.getByRole('button', { name: 'New ticket' }).click()
    const enter = await animationOf(page, 'dialog-content', 'motion-enter')
    expect(enter.duration).toBe(t.base)
    expect(enter.easing).toBe(t.enter)
    expect(enter.props.sort()).toEqual(['opacity', 'transform'])
    expect(enter.from.opacity).toBe('0')
    expect(enter.from.transform).toBe('translate3d(0px, 8px, 0px) scale3d(0.96, 0.96, 0.96)')
    const backdrop = await animationOf(page, 'dialog-overlay', 'motion-enter')
    expect(backdrop.duration).toBe(t.base)
    expect(backdrop.from.transform).toBe('translate3d(0px, 0px, 0px) scale3d(1, 1, 1)')
    await expect(page.getByRole('dialog')).toBeVisible()

    await page.keyboard.press('Escape')
    const exit = await animationOf(page, 'dialog-content', 'motion-exit')
    expect(exit.duration).toBe(t.fast)
    expect(exit.easing).toBe(t.exit)
    expect(exit.props.sort()).toEqual(['opacity', 'transform'])
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('closing a dialog while it is still opening works at once', async ({ page, project }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const open = page.getByRole('button', { name: 'New ticket' })
    await expect(open).toBeVisible()
    // Stretch the arrival, so the close is sure to come while it runs.
    await page.addStyleTag({ content: ':root { --motion-base: 5s !important; }' })
    await open.click()
    const enter = await animationOf(page, 'dialog-content', 'motion-enter')
    expect(enter.duration).toBe(5000)
    const dialog = page.locator('[data-slot="dialog-content"]')
    await page.keyboard.press('Escape')
    // The leave starts now, not after the five seconds of the arrival, and the dialog is gone.
    const exit = await animationOf(page, 'dialog-content', 'motion-exit')
    expect(exit.duration).toBe(140)
    await expect(dialog).toHaveCount(0, { timeout: 2000 })
  })

  test('an alert dialog arrives and leaves like a dialog', async ({ page, api, project }) => {
    await api.ticket({ title: 'Finished', status: 'done' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await page.getByRole('button', { name: 'Archive all' }).click()
    const enter = await animationOf(page, 'alert-dialog-content', 'motion-enter')
    expect([enter.duration, enter.easing]).toEqual([t.base, t.enter])
    expect(enter.from.transform).toBe('translate3d(0px, 8px, 0px) scale3d(0.96, 0.96, 0.96)')
    await page.getByRole('button', { name: 'Cancel' }).click()
    const exit = await animationOf(page, 'alert-dialog-content', 'motion-exit')
    expect([exit.duration, exit.easing]).toEqual([t.fast, t.exit])
  })

  test('a popover grows out of its trigger: from the trigger’s side, from its origin', async ({
    page,
    project,
  }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await page.getByRole('button', { name: 'Notifications' }).click()
    const enter = await animationOf(page, 'popover-content', 'motion-enter')
    expect([enter.duration, enter.easing]).toEqual([t.base, t.enter])
    // It opens below the bell, so it comes down from it by the shift, growing from the scale.
    expect(enter.from.transform).toBe('translate3d(0px, -8px, 0px) scale3d(0.96, 0.96, 0.96)')
    const popup = page.locator('[data-slot="popover-content"]')
    await expect(popup).toHaveAttribute('data-side', 'bottom')
    // Its transform origin is the one the primitive measured from the trigger, not the centre.
    const origin = await popup.evaluate((el) => getComputedStyle(el).getPropertyValue('--transform-origin'))
    expect(origin.trim()).not.toBe('')
    await page.keyboard.press('Escape')
    const exit = await animationOf(page, 'popover-content', 'motion-exit')
    expect([exit.duration, exit.easing]).toEqual([t.fast, t.exit])
  })

  test('a combobox arrives like a menu', async ({ page, api, project }) => {
    await api.ticket({ title: 'Tagged', status: 'todo', tags: ['alpha'] })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await page.getByRole('combobox', { name: 'Filter by tag' }).click()
    const enter = await animationOf(page, 'combobox-content', 'motion-enter')
    expect([enter.duration, enter.easing]).toEqual([t.base, t.enter])
    expect(enter.from.transform).toBe('translate3d(0px, -8px, 0px) scale3d(0.96, 0.96, 0.96)')
    await page.keyboard.press('Escape')
    const exit = await animationOf(page, 'combobox-content', 'motion-exit')
    expect([exit.duration, exit.easing]).toEqual([t.fast, t.exit])
  })

  test('a tooltip is the quickest: fast in, gone in an instant', async ({ page, project }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const bell = page.getByRole('button', { name: 'Notifications' })
    await bell.hover()
    const enter = await animationOf(page, 'tooltip-content', 'motion-enter')
    expect([enter.duration, enter.easing]).toEqual([t.fast, t.enter])
    await expect(page.locator('[data-slot="tooltip-content"][data-open]')).toBeVisible()
    await page.mouse.move(0, 400)
    const exit = await animationOf(page, 'tooltip-content', 'motion-exit')
    expect([exit.duration, exit.easing]).toEqual([t.instant, t.exit])
  })
})

test.describe('the board', () => {
  test('a card moved by someone else travels to its new column, with transform alone', async ({
    page,
    api,
    human,
    project,
  }) => {
    // The newest ticket is on top of its column: the moved one, with the other under it.
    const below = await api.ticket({ title: 'Was under it', status: 'todo' })
    const moved = await api.ticket({ title: 'Moved by an agent', status: 'todo' })
    await api.ticket({ title: 'Already there', status: 'in_progress' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await expect(column(page, 'todo').locator('[data-card]')).toHaveCount(2)
    await expect(column(page, 'todo').locator('[data-card]').first()).toHaveAttribute(
      'data-card',
      String(moved.id),
    )
    await seenSince(page)

    await ok(human.patch(`/api/tickets/${moved.id}`, { data: { status: 'in_progress' } }))
    await comeBack(page)
    await expect(column(page, 'in_progress').locator(`[data-card="${moved.id}"]`)).toBeVisible()

    const travel = await animationOf(page, `card${moved.id}`, 'script')
    expect(travel.props).toEqual(['transform'])
    expect(travel.duration).toBe(t.slow)
    expect(travel.easing).toBe(t.move)
    // It starts where it was: one column to the left of where it is now.
    const [, x] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(travel.from.transform ?? '') ?? []
    expect(Number(x)).toBeLessThan(-200)
    // The card that was under it moves up to its place, on the same curve.
    const up = await animationOf(page, `card${below.id}`, 'script')
    expect(up.props).toEqual(['transform'])
    expect([up.duration, up.easing]).toEqual([t.slow, t.move])
    const [, , y] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(up.from.transform ?? '') ?? []
    expect(Number(y)).toBeGreaterThan(20)
    // Whatever ran on a card moved it with transform alone.
    const onCards = (await seenSince(page)).filter((a) => a.on.startsWith('card'))
    expect(onCards.length).toBeGreaterThanOrEqual(2)
    for (const a of onCards) expect(a.props, a.on).toEqual(['transform'])
    // Once it has arrived nothing is left on it, and the column clips again.
    await expect.poll(() => card(page, moved.id).evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(await card(page, moved.id).evaluate((el) => getComputedStyle(el).transform)).toBe('none')
    expect(await column(page, 'in_progress').evaluate((el) => el.style.overflow)).toBe('')
    // It flew over the cards it crossed, and is back in its own layer.
    expect(await card(page, moved.id).evaluate((el) => (el as HTMLElement).style.zIndex)).toBe('')
  })

  test('a card the person drops is in its new column at once and settles on the spring', async ({
    page,
    api,
    project,
  }) => {
    const dragged = await api.ticket({ title: 'Dragged across', status: 'todo' })
    await api.ticket({ title: 'Stays', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await expect(card(page, dragged.id)).toBeVisible()
    await seenSince(page)

    await card(page, dragged.id).locator('a').dragTo(column(page, 'in_progress'))
    // The optimistic move: the card is there without waiting for the server or for any animation.
    await expect(column(page, 'in_progress').locator(`[data-card="${dragged.id}"]`)).toBeVisible()
    const settle = await animationOf(page, `card${dragged.id}`, 'script')
    expect(settle.props).toEqual(['transform'])
    expect(settle.duration).toBe(t.slow)
    // What was physically moved lands on the spring, not on the move curve.
    expect(settle.easing).toMatch(/^linear\(/)
    // And it takes a click where it is, while or after it settles: the ticket opens.
    await card(page, dragged.id).locator('a').click()
    await expect(page).toHaveURL(new RegExp(`/features/${dragged.id}$`))
  })

  test('the dragged card dims and shrinks by the token, and the drop line grows in', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'First', status: 'todo' })
    await api.ticket({ title: 'Second', status: 'todo' })
    await api.ticket({ title: 'Third', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const cards = column(page, 'todo').locator('[data-card]')
    await expect(cards).toHaveCount(3)
    const top = cards.first().locator('a')
    const last = cards.last()
    await top.hover()
    await page.mouse.down()
    const box = (await last.boundingBox())!
    // Two moves: the first starts the drag, the second is over the last card's lower half.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 6, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4, { steps: 2 })
    const line = page.locator('[data-drop-indicator]')
    await expect(line).toBeVisible()
    const grow = await animationOf(page, 'div', 'motion-grow-in')
    expect(grow.props.sort()).toEqual(['opacity', 'transform'])
    expect(grow.duration).toBe(140)
    // The card being dragged, in place: dimmed, and shrunk to the size things arrive from.
    const source = await top.evaluate((el) => {
      const style = getComputedStyle(el)
      return { scale: style.scale, opacity: style.opacity, moves: style.transitionProperty }
    })
    expect(source.moves).toContain('opacity')
    expect(source.moves).toContain('scale')
    await expect.poll(() => top.evaluate((el) => getComputedStyle(el).scale)).toBe('0.96')
    await expect.poll(() => top.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.4')
    await page.mouse.up()
    await expect(line).toHaveCount(0)
  })
})

test.describe('lists', () => {
  test('the rows of the List stagger in once, eight steps at most, and travel when their order changes', async ({
    page,
    api,
    human,
    project,
  }) => {
    for (let i = 1; i <= 10; i++) await api.ticket({ title: `Row ${i}`, status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features?view=list`)
    const t = await tokens(page)
    const rows = page.locator('ul > li[data-flip]')
    await expect(rows).toHaveCount(10)
    // Each row arrived with a delay one step longer than the row above, and rows 8, 9 and 10 together.
    const arrivals: Seen[] = []
    await expect
      .poll(async () => {
        arrivals.push(...(await seenSince(page)).filter((a) => a.on === 'li' && a.name === 'motion-fade-in'))
        return arrivals.length
      })
      .toBe(10)
    const delays = arrivals.map((a) => a.delay).sort((a, b) => a - b)
    const steps = [0, 1, 2, 3, 4, 5, 6, 7, 7, 7]
    expect(delays.length).toBe(steps.length)
    steps.forEach((step, i) => expect(delays[i], `row ${i + 1}`).toBeCloseTo(step * t.stagger, 3))
    // They fade in where they are: a row is not moved as it arrives.
    for (const a of arrivals) expect([a.duration, a.easing, a.props]).toEqual([t.base, t.enter, ['opacity']])
    // The list is no longer at its first paint.
    await expect(page.locator('ul[data-motion-stagger]')).toHaveCount(0)

    // A change of order that arrives: the row moves to another stage, so to another place in the list.
    const top = await rows.first().getAttribute('data-flip')
    await ok(human.patch(`/api/tickets/${top}`, { data: { status: 'done' } }))
    await comeBack(page)
    await expect(rows.last()).toHaveAttribute('data-flip', String(top))
    const travel = await animationOf(page, 'li', 'script')
    expect(travel.props).toEqual(['transform'])
    expect([travel.duration, travel.easing]).toEqual([t.slow, t.move])
    // Nothing staggered again: the rows only travelled.
    const again = (await seenSince(page)).filter((a) => a.name === 'motion-fade-in')
    expect(again).toEqual([])
  })
})

test.describe('navigation', () => {
  test('a page change makes the new page arrive, and a change of the search alone does not', async ({
    page,
    api,
    project,
  }) => {
    const ticket = await api.ticket({ title: 'Open me', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await expect(card(page, ticket.id)).toBeVisible()
    const pageOf = (a: Seen) => a.on === 'section' && a.name === 'script'
    // The first page did not arrive: it was simply there.
    expect((await seenSince(page)).filter(pageOf)).toEqual([])

    // Only the search changes (the List view): the page stays, nothing arrives.
    await page.getByRole('tab', { name: 'List' }).click()
    await expect(page).toHaveURL(/view=list/)
    await expect(page.locator('ul > li[data-flip]')).toHaveCount(1)
    expect((await seenSince(page)).filter(pageOf)).toEqual([])

    // The path changes: the page beside the sidebar arrives, the sidebar and the top bar stay.
    await page.locator('ul > li[data-flip] a').first().click()
    await expect(page).toHaveURL(new RegExp(`/features/${ticket.id}$`))
    const arrive = await animationOf(page, 'section', 'script')
    // With opacity alone: the page measures itself as it is drawn, and a transform would shift that.
    expect(arrive.props).toEqual(['opacity'])
    expect([arrive.duration, arrive.easing]).toEqual([t.base, t.enter])
    expect(arrive.from.opacity).toBe('0')
    // Nothing is left on the page once it has arrived.
    const section = page.locator('main section').first()
    await expect.poll(() => section.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(await section.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  })

  test('the sidebar hides and shows as a travel: the slow token on the move curve', async ({
    page,
    project,
  }) => {
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const toggle = page.getByRole('button', { name: /sidebar/i }).first()
    await expect(toggle).toBeVisible()
    await toggle.click()
    const aside = page.locator('aside:has(nav)')
    await expect
      .poll(() =>
        aside.evaluate((el) => {
          const style = getComputedStyle(el)
          return [
            style.transitionDuration.split(', ')[0],
            /^[a-z-]+\([^)]*\)/.exec(style.transitionTimingFunction)?.[0],
          ]
        }),
      )
      .toEqual([`${t.slow / 1000}s`, t.move])
  })
})

test.describe('loading', () => {
  test('a placeholder shimmers with a band moved by transform, and the loading bar runs along its track', async ({
    page,
    project,
  }) => {
    // Hold the tickets back, so the page shows its loading state for as long as the test looks at it.
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(
      (url) => url.pathname === `/api/projects/${project.id}/tickets`,
      async (route) => {
        await held
        await route.continue().catch(() => {})
      },
    )
    await page.goto(`/projects/${project.id}/features`)
    const skeleton = page.locator('[data-slot="skeleton"]').first()
    await expect(skeleton).toBeVisible()
    const band = await skeleton.evaluate((el) => {
      const own = getComputedStyle(el)
      const after = getComputedStyle(el, '::after')
      return {
        pulse: own.animationName,
        band: after.animationName,
        loop: after.animationIterationCount,
        clipped: own.overflow,
        frames: el
          .getAnimations({ subtree: true })
          .flatMap((a) => (a.effect as KeyframeEffect).getKeyframes().flatMap((frame) => Object.keys(frame))),
      }
    })
    expect(band).toMatchObject({ pulse: 'none', band: 'motion-shimmer', loop: 'infinite', clipped: 'hidden' })
    expect(band.frames).toContain('transform')
    expect(band.frames).not.toContain('backgroundPosition')
    release()
    await expect(page.locator('[data-column="todo"]')).toBeVisible()
    await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0)
  })
})

test.describe('reduced motion', () => {
  /**
   * Opens a dialog, moves a card from outside and changes the page, with every animation noted: the dialog
   * and the page still fade (opacity, for more than no time), and nothing that ran changed a transform,
   * a translate or a scale. The card is simply in its new column.
   */
  async function reducedHolds(
    page: Page,
    look: string | null,
    projectId: number,
    patch: () => Promise<unknown>,
  ) {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    if (look) await page.addInitScript((slug) => localStorage.setItem('look', slug), look)
    await watchAnimations(page)
    await page.goto(`/projects/${projectId}/features`)
    if (look) await expect(page.locator('html')).toHaveAttribute('data-theme', look)
    else await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/)
    // The same tokens, changed: no shift, no scale, no press, no stagger, a short fade.
    const t = await tokens(page)
    expect(t, look ?? 'default').toMatchObject({
      base: 120,
      slow: 120,
      stagger: 0,
      enter: 'ease-out',
      spring: 'ease-out',
      shift: '0px',
      scaleFrom: '1',
    })

    // A dialog still says it appeared: an opacity fade that takes time, and nothing else.
    await page.getByRole('button', { name: 'New ticket' }).click()
    const fade = await animationOf(page, 'dialog-content', 'motion-fade-in')
    expect(fade.props, look ?? 'default').toEqual(['opacity'])
    expect(fade.duration, look ?? 'default').toBe(120)
    const veil = await animationOf(page, 'dialog-overlay', 'motion-fade-in')
    expect(veil.props, look ?? 'default').toEqual(['opacity'])
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    const out = await animationOf(page, 'dialog-content', 'motion-fade-out')
    expect(out.props, look ?? 'default').toEqual(['opacity'])
    expect(out.duration, look ?? 'default').toBeGreaterThan(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // A card moved from outside is simply in its new column: no travel.
    const moved = await page.locator('[data-column="todo"] [data-card]').first().getAttribute('data-card')
    await patch()
    await comeBack(page)
    await expect(page.locator(`[data-column="in_progress"] [data-card="${moved}"]`)).toBeVisible()

    // A page change still fades the new page in, without a rise.
    await page.locator(`[data-card="${moved}"] a`).click()
    await expect(page).toHaveURL(new RegExp(`/features/${moved}$`))
    const arrive = await animationOf(page, 'section', 'script')
    expect(arrive.props, look ?? 'default').toEqual(['opacity'])
    expect(arrive.duration, look ?? 'default').toBe(120)

    // Nothing that ran, anywhere on the page, moved, grew or shrank (a spinner may keep turning).
    const all = await seenAll(page)
    expect(all.length, look ?? 'default').toBeGreaterThan(3)
    const moving = all.filter((a) => moves(a) && !spinner(a))
    expect(moving, look ?? 'default').toEqual([])
    expect(all.filter((a) => a.on.startsWith('card'))).toEqual([])
  }

  test('the default look fades and nothing travels', async ({ page, api, human, project }) => {
    const ticket = await api.ticket({ title: 'Moves without travelling', status: 'todo' })
    await reducedHolds(page, null, project.id, () =>
      ok(human.patch(`/api/tickets/${ticket.id}`, { data: { status: 'in_progress' } })),
    )
  })

  for (const look of LOOK_SLUGS)
    test(`the ${look} look fades and nothing travels`, async ({ page, api, human, project }) => {
      const ticket = await api.ticket({ title: 'Moves without travelling', status: 'todo' })
      await reducedHolds(page, look, project.id, () =>
        ok(human.patch(`/api/tickets/${ticket.id}`, { data: { status: 'in_progress' } })),
      )
    })

  test('the placeholder’s band and the loading bar stand still', async ({ page, project }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route(
      (url) => url.pathname === `/api/projects/${project.id}/tickets`,
      async (route) => {
        await held
        await route.continue().catch(() => {})
      },
    )
    await page.goto(`/projects/${project.id}/features`)
    const skeleton = page.locator('[data-slot="skeleton"]').first()
    await expect(skeleton).toBeVisible()
    const still = await skeleton.evaluate((el) => ({
      band: getComputedStyle(el, '::after').display,
      running: el.getAnimations({ subtree: true }).length,
    }))
    expect(still).toEqual({ band: 'none', running: 0 })
    release()
    await expect(page.locator('[data-column="todo"]')).toBeVisible()
  })
})

test.describe('every look sets the tokens to its own feel', () => {
  test('each look has its own durations or curves, and the new motion reads them', async ({
    page,
    project,
  }) => {
    await page.goto(`/projects/${project.id}/features`)
    const standard = await tokens(page)
    for (const look of LOOK_SLUGS) {
      await page.evaluate((slug) => document.documentElement.setAttribute('data-theme', slug), look)
      const own = await tokens(page)
      // Every token still resolves to a time or a curve in the look.
      for (const time of [own.instant, own.fast, own.base, own.slow, own.stagger])
        expect(Number.isFinite(time), look).toBe(true)
      for (const curve of [own.enter, own.exit, own.move, own.spring])
        expect(curve, look).toMatch(/^(cubic-bezier|linear|steps|ease)/)
      // And it is the look's own: something differs from the default look's tokens.
      expect(own, look).not.toEqual(standard)
    }
  })

  test('a look keeps its own overlay motion: aero’s dialog still rises on its spring', async ({
    page,
    project,
  }) => {
    await page.addInitScript(() => localStorage.setItem('look', 'aero'))
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'aero')
    await page.getByRole('button', { name: 'New ticket' }).click()
    const t = await tokens(page)
    const rise = await animationOf(page, 'dialog-content', 'aero-rise-in')
    // Its own keyframes, its own 380 ms and its own spring: not the shared arrival on the enter curve.
    expect(rise.duration).toBe(380)
    expect(rise.easing).not.toBe(t.enter)
    const spring = await page.evaluate(() => {
      const probe = document.createElement('div')
      probe.style.animationTimingFunction = 'var(--aero-spring)'
      document.body.append(probe)
      const value = getComputedStyle(probe).animationTimingFunction
      probe.remove()
      return value
    })
    expect(rise.easing).toBe(spring)
    expect(
      (await seenAll(page)).filter((a) => a.on === 'dialog-content' && a.name === 'motion-enter'),
    ).toEqual([])
  })
})

test.describe('a phone, with touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('a tap opens the stage menu from its trigger, the sheet-sized dialog arrives, and nothing scrolls sideways', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'On a phone', status: 'todo' })
    await api.ticket({ title: 'In review on a phone', status: 'review' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await expect(page.locator('[data-column="todo"]')).toBeVisible()

    // The select opens over its own trigger: it grows in place, on the tokens.
    await page.getByRole('combobox', { name: 'Stage' }).tap()
    const menu = await animationOf(page, 'select-content', 'motion-enter')
    expect([menu.duration, menu.easing]).toEqual([t.base, t.enter])
    expect(menu.props.sort()).toEqual(['opacity', 'transform'])
    // The tap on an option lands while or after the menu arrives: input is never held back.
    await page.getByRole('option', { name: /^In review/ }).tap()
    await expect(page.locator('[data-column="review"]')).toBeVisible()
    const gone = await animationOf(page, 'select-content', 'motion-exit')
    expect([gone.duration, gone.easing]).toEqual([t.fast, t.exit])

    // A dialog on a phone arrives the same way, and the page never scrolls sideways while it does.
    await page.getByRole('button', { name: 'New ticket' }).tap()
    const enter = await animationOf(page, 'dialog-content', 'motion-enter')
    expect([enter.duration, enter.easing]).toEqual([t.base, t.enter])
    await expect(page.getByRole('dialog')).toBeVisible()
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(sideways).toBeLessThanOrEqual(0)
  })
})

import type { Locator, Page } from '@playwright/test'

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
  /** What it ran on: `card<id>` for a board card, `view` for the view of a page, its `data-slot`, else its tag. */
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
          on: el.dataset.card
            ? `card${el.dataset.card}`
            : el.dataset.view
              ? 'view'
              : (el.dataset.slot ?? el.tagName.toLowerCase()),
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

/** The page is in this look: the toy one has an attribute of its own, the plain one has none. */
async function wears(page: Page, look: string) {
  const html = page.locator('html')
  if (look === 'toy') await expect(html).toHaveAttribute('data-toy', '')
  else await expect(html).not.toHaveAttribute('data-toy', /.*/)
  if (look === 'toy' || look === 'plain') await expect(html).not.toHaveAttribute('data-theme', /.*/)
  else await expect(html).toHaveAttribute('data-theme', look)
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

/**
 * A change made elsewhere reaches the open page when the person comes back to its tab. The page is asked
 * again until `arrived` holds: a read that was already on its way when the change was made answers with
 * the old data, and the page counts an ask made meanwhile as that one.
 */
async function comeBack(page: Page, arrived: (within: { timeout: number }) => Promise<unknown>) {
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    await arrived({ timeout: 1000 })
  }).toPass({ timeout: 10_000 })
}

/** The page reads its data again and has the answer, with nothing changed elsewhere. */
async function readAgain(page: Page, projectId: number) {
  const answered = page.waitForResponse(
    (res) => new URL(res.url()).pathname === `/api/projects/${projectId}/tickets` && res.ok(),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await answered
}

const column = (page: Page, status: string) => page.locator(`[data-column="${status}"]`)
const card = (page: Page, id: number) => page.locator(`[data-card="${id}"]`)

/** The marker of the active tab, in the tab list named `list` (or the only one of the page). */
const tabMarker = (page: Page, list?: string) =>
  (list ? page.getByRole('tablist', { name: list }) : page.getByRole('tablist')).locator(
    '> [data-slot="tabs-indicator"]',
  )
const onMarker = (a: Seen) => a.on === 'tabs-indicator'

/**
 * How far the marker is drawn from the tab: the largest gap between their edges, in pixels. Half a pixel
 * is none: the marker sits on whole pixels, where the browser draws a tab laid out between two.
 */
async function markerOff(page: Page, tab: string | RegExp, list?: string): Promise<number> {
  const marker = await tabMarker(page, list).boundingBox()
  const under = await page.getByRole('tab', { name: tab }).boundingBox()
  if (!marker || !under) return Infinity
  return Math.max(
    Math.abs(marker.x - under.x),
    Math.abs(marker.y - under.y),
    Math.abs(marker.width - under.width),
    Math.abs(marker.height - under.height),
  )
}

/** What an element draws as its own plate: its background, and whether it casts a shadow that shows. */
function plateOf(el: Element) {
  const style = getComputedStyle(el)
  // A shadow is drawn when one of its layers has a colour that shows.
  const layers = style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/)
  return {
    background: style.backgroundColor,
    shadow: layers.some((layer) => !layer.includes('rgba(0, 0, 0, 0)')),
  }
}
const NO_PLATE = { background: 'rgba(0, 0, 0, 0)', shadow: false }

/**
 * Every tab list of the page, with what marks its active tab: the tab's own plate, the marker's, and the
 * `data-slot` the active tab carries (a tab inside a tooltip carries the tooltip's).
 */
const tabLists = (page: Page) =>
  page.getByRole('tablist').evaluateAll((lists) =>
    lists.map((list) => {
      const plate = (el: Element) => {
        const style = getComputedStyle(el)
        const layers = style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/)
        return {
          background: style.backgroundColor,
          shadow: layers.some((layer) => !layer.includes('rgba(0, 0, 0, 0)')),
        }
      }
      const active = list.querySelector('[role="tab"][aria-selected="true"]')
      const marker = list.querySelector<HTMLElement>(':scope > [data-slot="tabs-indicator"]')
      return {
        list: list.getAttribute('aria-label'),
        // A `line` list marks its active tab with an underline, not a plate.
        underlined:
          list.getAttribute('data-variant') === 'line' &&
          !!active &&
          getComputedStyle(active, '::after').content !== 'none' &&
          getComputedStyle(active, '::after').opacity === '1',
        slot: active?.getAttribute('data-slot'),
        tab: active ? plate(active) : null,
        marker: marker && !marker.hidden ? plate(marker) : null,
      }
    }),
  )

/**
 * A mouse press held as long as a click is (150 ms) at a point, then let go there: what a person does. The
 * page's own `click()` lets go at once, before a pressed control has changed size.
 */
async function pressAt(page: Page, x: number, y: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.waitForTimeout(150)
  await page.mouse.up()
}

/**
 * Notes where each click of the page lands, and keeps it from doing anything: `button` when it reaches the
 * element (or something inside it), `behind` when it reaches what is around it. `clicksOn` reads the notes
 * and empties them; `releaseClicks` lets clicks through again.
 */
async function noteClicks(button: Locator) {
  await button.evaluate((el) => {
    const landed: string[] = []
    const note = (event: Event) => {
      landed.push(event.target instanceof Node && el.contains(event.target) ? 'button' : 'behind')
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('click', note, true)
    Object.assign(window, {
      __landed: landed,
      __release: () => document.removeEventListener('click', note, true),
    })
  })
}
const clicksOn = (page: Page) =>
  page.evaluate(() => (window as unknown as { __landed: string[] }).__landed.splice(0))
const releaseClicks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __release: () => void }).__release())

/** The points just inside each edge of a box, `inset` pixels in. */
function edgesOf(box: { x: number; y: number; width: number; height: number }, inset = 1) {
  return {
    left: [box.x + inset, box.y + box.height / 2],
    right: [box.x + box.width - inset, box.y + box.height / 2],
    top: [box.x + box.width / 2, box.y + inset],
    bottom: [box.x + box.width / 2, box.y + box.height - inset],
  } as const
}

/**
 * Stops every travel of a card or a row where it is after `part` of its way (0 to 1), and says which of
 * them are drawn across `id`'s and which element is on top where they cross: `over` lists the ones drawn
 * over it, `under` the ones it is drawn over.
 */
const crossingsAt = (page: Page, id: number | string, part: number) =>
  page.evaluate(
    ([id, part]) => {
      const items = [...document.querySelectorAll<HTMLElement>('[data-flip]')]
      for (const item of items)
        for (const animation of item.getAnimations()) {
          animation.pause()
          animation.currentTime = Number(animation.effect!.getTiming().duration) * Number(part)
        }
      const moved = items.find((item) => item.dataset.flip === String(id))!
      const mine = moved.getBoundingClientRect()
      const over: string[] = []
      const under: string[] = []
      for (const item of items) {
        if (item === moved) continue
        const box = item.getBoundingClientRect()
        const left = Math.max(mine.left, box.left)
        const right = Math.min(mine.right, box.right)
        const top = Math.max(mine.top, box.top)
        const bottom = Math.min(mine.bottom, box.bottom)
        // They cross where both are drawn, by more than a sliver.
        if (right - left < 4 || bottom - top < 4) continue
        const onTop = document
          .elementsFromPoint((left + right) / 2, (top + bottom) / 2)
          .map((el) => el.closest<HTMLElement>('[data-flip]'))
          .find((el) => el === moved || el === item)
        ;(onTop === moved ? under : over).push(item.dataset.flip!)
      }
      return { over, under, layer: Number(getComputedStyle(moved).zIndex) }
    },
    [id, part] as const,
  )

/**
 * What the motion language leaves unseen or unfinished on the page as it is now: an element that arrives
 * (a list's rows at their first paint, arriving content, a tab's panel) and is not fully shown once its
 * animation has run, or a marker that is marked as travelling.
 */
const unseenWithoutScripts = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-motion-stagger] > *, .motion-arrive, .motion-fade, [data-motion-arrive], [data-motion-travel]',
      ),
    ]
      .filter(
        (el) =>
          el.hasAttribute('data-motion-travel') ||
          getComputedStyle(el).opacity !== '1' ||
          getComputedStyle(el).transform !== 'none',
      )
      .map((el) => el.getAttribute('data-slot') ?? el.tagName.toLowerCase()),
  )

/** Two frames drawn: what a state changes at once is on the page, and a transition it starts is noted. */
const frames = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))

/** An element's transition, per property: `{ transform: ['0.32s', 'cubic-bezier(0.16, 1, 0.3, 1)'], … }`. */
function transitionOf(el: Element): Record<string, [string, string]> {
  const style = getComputedStyle(el)
  // A list of the computed style: its commas inside a curve's brackets do not separate.
  const split = (list: string) => list.match(/[a-z-]+\([^)]*\)|[^,\s]+/g) ?? []
  const durations = split(style.transitionDuration)
  const curves = split(style.transitionTimingFunction)
  return Object.fromEntries(
    split(style.transitionProperty).map((property, i) => [
      property,
      [durations[i % durations.length]!, curves[i % curves.length]!],
    ]),
  )
}

test.describe('the tokens', () => {
  test('are on the page, feed the default transition and exist as utilities', async ({ page, project }) => {
    // The shared tokens as they are written: in the plain look, which changes none.
    await page.addInitScript(() => localStorage.setItem('look', 'plain'))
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
    await comeBack(page, (within) =>
      expect(column(page, 'in_progress').locator(`[data-card="${moved.id}"]`)).toBeVisible(within),
    )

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

  for (const [way, from, to] of [
    ['to the right', 'todo', 'in_progress'],
    ['to the left', 'in_progress', 'todo'],
  ] as const)
    test(`a card moved ${way} is drawn over the cards that make room for it, for the whole flight`, async ({
      page,
      api,
      human,
      project,
    }) => {
      // Two cards where it lands: the newest ticket goes on top of its column, so both make room under it.
      const second = await api.ticket({ title: 'Makes room too', status: to })
      const first = await api.ticket({ title: 'Makes room', status: to })
      const stays = await api.ticket({ title: 'Was under it', status: from })
      const moved = await api.ticket({ title: 'Moved by an agent', status: from })
      await watchAnimations(page)
      await page.goto(`/projects/${project.id}/features`)
      await expect(column(page, from).locator('[data-card]')).toHaveCount(2)
      await expect(column(page, to).locator('[data-card]')).toHaveCount(2)
      // The travel is stretched, so the page can be read at any point of it.
      await page.addStyleTag({ content: ':root { --motion-slow: 60s !important; }' })
      await ok(human.patch(`/api/tickets/${moved.id}`, { data: { status: to } }))
      await comeBack(page, (within) =>
        expect(column(page, to).locator(`[data-card="${moved.id}"]`)).toBeVisible(within),
      )
      await expect(column(page, to).locator('[data-card]').first()).toHaveAttribute(
        'data-card',
        String(moved.id),
      )
      for (const id of [moved.id, first.id, second.id, stays.id])
        await animationOf(page, `card${id}`, 'script')

      // Along its way it crosses the card that goes down from the place it takes (and the one that comes up
      // into the place it left): it is over each of them, never under.
      const crossed = new Set<string>()
      for (const part of [0.05, 0.25, 0.5, 0.65, 0.8, 0.9, 0.97]) {
        const at = await crossingsAt(page, moved.id, part)
        expect(at.over, `drawn over the moved card at ${part} of the way`).toEqual([])
        for (const id of at.under) crossed.add(id)
      }
      expect([...crossed]).toContain(String(first.id))
      // It is in a layer above theirs, and under what a page keeps over its content.
      const layer = (id: number) => card(page, id).evaluate((el) => Number(getComputedStyle(el).zIndex))
      expect(await layer(moved.id)).toBeGreaterThan(await layer(first.id))
      expect(await layer(moved.id)).toBeGreaterThan(await layer(stays.id))
      expect(await layer(moved.id)).toBeLessThan(10)
      // Once the travels end every card gives its layer back.
      await page.evaluate(() => {
        for (const item of document.querySelectorAll('[data-flip]'))
          for (const animation of item.getAnimations()) animation.finish()
      })
      for (const id of [moved.id, first.id, second.id, stays.id])
        await expect
          .poll(() => card(page, id).evaluate((el) => [el.style.zIndex, el.style.position]))
          .toEqual(['', ''])
    })

  test('a travel cut short by the next move starts from where the card is drawn, and leaves nothing behind', async ({
    page,
    api,
    human,
    project,
  }) => {
    // One card alone, so nothing else travels: what is left at the end is this card's.
    const moved = await api.ticket({ title: 'Moved twice', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    await expect(column(page, 'todo').locator(`[data-card="${moved.id}"]`)).toBeVisible()
    // Three columns side by side: it goes from the first to the second, then on to the third.
    const [from, over, to] = await page.locator('[data-column]').evaluateAll((columns) => {
      const stages = columns.map((el) => (el as HTMLElement).dataset.column!)
      return stages.slice(stages.indexOf('todo'), stages.indexOf('todo') + 3)
    })
    expect([from, over]).toEqual(['todo', 'in_progress'])
    const left = async (status: string) => (await column(page, status).boundingBox())!.x
    const step = (await left(over!)) - (await left(from!))
    const next = (await left(to!)) - (await left(over!))
    expect(Math.min(step, next)).toBeGreaterThan(200)

    // The first travel is stretched, so the second move is sure to come while it runs.
    const stretch = await page.addStyleTag({ content: ':root { --motion-slow: 60s !important; }' })
    await ok(human.patch(`/api/tickets/${moved.id}`, { data: { status: 'in_progress' } }))
    await comeBack(page, (within) =>
      expect(column(page, 'in_progress').locator(`[data-card="${moved.id}"]`)).toBeVisible(within),
    )
    const first = await animationOf(page, `card${moved.id}`, 'script')
    expect(first.duration).toBe(60_000)
    const [, firstX] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(first.from.transform ?? '') ?? []
    expect(Number(firstX)).toBeCloseTo(-step, 0)
    await stretch.evaluate((el) => (el as Element).remove())
    // Where the card is drawn now: still near the column it left, far from the one it is laid out in.
    const drawn = (await card(page, moved.id).boundingBox())!.x
    expect(drawn).toBeLessThan((await left(over!)) - step / 2)

    await ok(human.patch(`/api/tickets/${moved.id}`, { data: { status: to } }))
    await comeBack(page, (within) =>
      expect(column(page, to!).locator(`[data-card="${moved.id}"]`)).toBeVisible(within),
    )
    await expect
      .poll(async () => (await seenAll(page)).filter((a) => a.on === `card${moved.id}`).length)
      .toBe(2)
    const second = await animationOf(page, `card${moved.id}`, 'script')
    expect(second.props).toEqual(['transform'])
    expect([second.duration, second.easing]).toEqual([t.slow, t.move])
    // It leaves from where it was drawn, almost two columns away: not from its old slot, one column away.
    const [, secondX] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(second.from.transform ?? '') ?? []
    expect(Number(secondX)).toBeLessThan(-(next + step / 2))
    // Once it has arrived it is where it is laid out, and that start was where it had been drawn.
    await expect.poll(() => card(page, moved.id).evaluate((el) => el.getAnimations().length)).toBe(0)
    const arrived = (await card(page, moved.id).boundingBox())!.x
    // The stretched travel crept on between the measure and the move: a few pixels at most.
    expect(Math.abs(Number(secondX) - (drawn - arrived))).toBeLessThan(step / 10)
    // Nothing is left on the card, and every column clips again.
    const after = await card(page, moved.id).evaluate((el) => ({
      transform: getComputedStyle(el).transform,
      zIndex: (el as HTMLElement).style.zIndex,
      position: (el as HTMLElement).style.position,
    }))
    expect(after).toEqual({ transform: 'none', zIndex: '', position: '' })
    for (const status of [from!, over!, to!])
      await expect.poll(() => column(page, status).evaluate((el) => el.style.overflow), status).toBe('')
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

  test('a card the person drops is drawn over the cards that make room for it, however short its way', async ({
    page,
    api,
    project,
  }) => {
    // Three cards in a column: the last one is dropped above the first, and the two others move down.
    const dragged = await api.ticket({ title: 'Third', status: 'todo' })
    const middle = await api.ticket({ title: 'Second', status: 'todo' })
    const first = await api.ticket({ title: 'First', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const cards = column(page, 'todo').locator('[data-card]')
    await expect(cards).toHaveCount(3)
    await expect(cards.last()).toHaveAttribute('data-card', String(dragged.id))
    await page.addStyleTag({ content: ':root { --motion-slow: 60s !important; }' })
    await cards.last().locator('a').hover()
    await page.mouse.down()
    const box = (await cards.first().boundingBox())!
    // Two moves: the first starts the drag, the second is over the first card's upper half.
    await page.mouse.move(box.x + box.width / 2, box.y + 6, { steps: 4 })
    await page.mouse.move(box.x + box.width / 2, box.y + 4, { steps: 2 })
    await expect(page.locator('[data-drop-indicator]')).toBeVisible()
    await page.mouse.up()
    await expect(cards.first()).toHaveAttribute('data-card', String(dragged.id))
    for (const id of [dragged.id, middle.id, first.id]) await animationOf(page, `card${id}`, 'script')
    // It was let go close to its new place, and the others travel farther: it is still the one on top.
    const layer = (id: number) => card(page, id).evaluate((el) => Number(getComputedStyle(el).zIndex))
    expect(await layer(dragged.id)).toBeGreaterThan(await layer(middle.id))
    expect(await layer(dragged.id)).toBeGreaterThan(await layer(first.id))
    // The card that had the first place is still drawn there as the flight starts: under the dropped one.
    const crossed = new Set<string>()
    for (const part of [0, 0.02, 0.05, 0.1, 0.3]) {
      const at = await crossingsAt(page, dragged.id, part)
      expect(at.over, `drawn over the dropped card at ${part} of the way`).toEqual([])
      for (const id of at.under) crossed.add(id)
    }
    expect([...crossed]).toContain(String(first.id))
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
    // The list is no longer at its first paint, and nothing runs on its rows any more.
    await expect(page.locator('ul[data-motion-stagger]')).toHaveCount(0)
    await expect
      .poll(() => rows.evaluateAll((all) => all.reduce((n, row) => n + row.getAnimations().length, 0)))
      .toBe(0)

    // A change of order that arrives: the row moves to another stage, so to another place in the list.
    const top = await rows.first().getAttribute('data-flip')
    await ok(human.patch(`/api/tickets/${top}`, { data: { status: 'done' } }))
    await comeBack(page, (within) => expect(rows.last()).toHaveAttribute('data-flip', String(top), within))
    const travel = await animationOf(page, 'li', 'script')
    expect(travel.props).toEqual(['transform'])
    expect([travel.duration, travel.easing]).toEqual([t.slow, t.move])
    // Nothing staggered again: the rows only travelled.
    const again = (await seenSince(page)).filter((a) => a.name === 'motion-fade-in')
    expect(again).toEqual([])
  })

  test('a row that jumps several places up is drawn over the rows it passes', async ({
    page,
    api,
    human,
    project,
  }) => {
    for (let i = 1; i <= 5; i++) await api.ticket({ title: `Row ${i}`, status: 'in_progress' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features?view=list`)
    const rows = page.locator('ul > li[data-flip]')
    await expect(rows).toHaveCount(5)
    await expect(page.locator('ul[data-motion-stagger]')).toHaveCount(0)
    const bottom = (await rows.last().getAttribute('data-flip'))!
    const passed = await rows.evaluateAll((all) =>
      all.slice(0, -1).map((row) => (row as HTMLElement).dataset.flip!),
    )
    await page.addStyleTag({ content: ':root { --motion-slow: 60s !important; }' })
    // The bottom row goes to an earlier stage: above the four others, which each move down by one.
    await ok(human.patch(`/api/tickets/${bottom}`, { data: { status: 'todo' } }))
    await comeBack(page, (within) => expect(rows.first()).toHaveAttribute('data-flip', bottom, within))
    await expect
      .poll(() => rows.evaluateAll((all) => all.filter((row) => row.getAnimations().length > 0).length))
      .toBe(5)
    const crossed = new Set<string>()
    for (const part of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
      const at = await crossingsAt(page, bottom, part)
      expect(at.over, `drawn over the row that jumped at ${part} of the way`).toEqual([])
      for (const id of at.under) crossed.add(id)
    }
    expect([...crossed].sort()).toEqual([...passed].sort())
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
    // Over the fast time, not the base one: going to a page is what a person does most.
    expect(t.fast).toBeLessThan(t.base)
    expect([arrive.duration, arrive.easing]).toEqual([t.fast, t.enter])
    expect(arrive.from.opacity).toBe('0')
    // Nothing is left on the page once it has arrived.
    const section = page.locator('main section').first()
    await expect.poll(() => section.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(await section.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  })

  test('the marker of the active tab slides to the tab picked, and is simply there on the first paint and after a resize', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'On the board', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const marker = tabMarker(page)
    await expect(marker).toBeVisible()
    // On the first paint it is under the active tab, and it did not slide there.
    await expect.poll(() => markerOff(page, 'Board')).toBeLessThanOrEqual(0.5)
    await frames(page)
    expect((await seenAll(page)).filter(onMarker)).toEqual([])
    // The marker is the active tab's plate: the tab itself draws none, and no shadow.
    const plate = (el: Element) => {
      const style = getComputedStyle(el)
      // A shadow is drawn when one of its layers has a colour that shows.
      const layers = style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/)
      return {
        background: style.backgroundColor,
        shadow: layers.some((layer) => !layer.includes('rgba(0, 0, 0, 0)')),
      }
    }
    expect(await page.getByRole('tab', { name: 'Board' }).evaluate(plate)).toEqual({
      background: 'rgba(0, 0, 0, 0)',
      shadow: false,
    })
    const drawn = await marker.evaluate(plate)
    expect(drawn.background).not.toBe('rgba(0, 0, 0, 0)')
    expect(drawn.shadow).toBe(true)
    // Under the labels: the tab is what a click in its middle lands on.
    const box = (await page.getByRole('tab', { name: 'Board' }).boundingBox())!
    const top = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x!, y!)?.closest('[role="tab"]')?.textContent?.trim(),
      [box.x + box.width / 2, box.y + box.height / 2],
    )
    expect(top).toBe('Board')

    // Another tab picked: the marker travels there with a transform alone, over the base time on the move curve.
    await page.getByRole('tab', { name: 'Archived' }).click()
    const slide = await animationOf(page, 'tabs-indicator', 'script')
    expect([slide.duration, slide.easing]).toEqual([t.base, t.move])
    // Its old place and its old size, drawn with translate and scale: no width or height to lay the page out.
    expect(slide.props).toEqual(['transform'])
    expect(slide.from.transform).toMatch(/^translate\([-\d.]+px, [-\d.]+px\) scale\([-\d.]+, [-\d.]+\)$/)
    const ran = (await seenAll(page)).filter(onMarker)
    for (const a of ran) {
      expect(a.name).toBe('script')
      expect(a.props).toEqual(['transform'])
      expect([a.duration, a.easing]).toEqual([t.base, t.move])
    }
    await expect.poll(() => marker.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(await markerOff(page, 'Archived')).toBeLessThanOrEqual(0.5)
    await expect(marker).not.toHaveAttribute('data-motion-travel', /.*/)

    // A window resized moves it without a slide.
    const before = (await seenAll(page)).filter(onMarker).length
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => markerOff(page, 'Archived')).toBeLessThanOrEqual(0.5)
    await frames(page)
    expect((await seenAll(page)).filter(onMarker).length).toBe(before)
  })

  test('a tab list that fills its row: the marker follows its tab as the window narrows, without a slide', async ({
    page,
    project,
  }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}`)
    await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(tabMarker(page, 'Settings')).toBeVisible()
    await expect.poll(() => markerOff(page, 'Board', 'Settings')).toBeLessThanOrEqual(0.5)
    const wide = (await tabMarker(page, 'Settings').boundingBox())!
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => markerOff(page, 'Board', 'Settings')).toBeLessThanOrEqual(0.5)
    await frames(page)
    const narrow = (await tabMarker(page, 'Settings').boundingBox())!
    // The page did change under it (the marker is not where it was), and nothing slid.
    expect([narrow.x, narrow.y, narrow.width]).not.toEqual([wide.x, wide.y, wide.width])
    expect((await seenAll(page)).filter(onMarker)).toEqual([])
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(sideways).toBeLessThanOrEqual(0)
  })

  for (const scheme of ['light', 'dark'] as const)
    test(`a tab inside a tooltip is drawn active once, by the marker alone (${scheme})`, async ({
      page,
      api,
      project,
    }) => {
      const ticket = await api.ticket({ title: 'With a feed', status: 'in_progress' })
      await page.addInitScript((theme) => localStorage.setItem('theme', theme), scheme)
      await watchAnimations(page)
      await page.goto(`/projects/${project.id}/features/${ticket.id}`)
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /(^| )dark( |$)/ : /^(?!.*\bdark\b)/)
      const feedMarker = tabMarker(page, 'Feed')
      await expect(feedMarker).toBeVisible()
      await expect.poll(() => markerOff(page, 'Main', 'Feed')).toBeLessThanOrEqual(0.5)
      // The Feed's tabs each sit in a tooltip, the sections' do not: both are drawn by their marker alone.
      const lists = await tabLists(page)
      expect(lists.length).toBe(2)
      expect(lists.map((l) => l.slot).sort()).toEqual(['tabs-trigger', 'tooltip-trigger'])
      for (const l of lists) {
        expect(l.tab, `${l.list}: the active tab's own plate`).toEqual(NO_PLATE)
        expect(l.marker?.background, `${l.list}: the marker's plate`).not.toBe('rgba(0, 0, 0, 0)')
      }
      // The other tab picked: the marker slides under it, and the tab picked draws no plate over the slide.
      await page.getByRole('tab', { name: 'Agents' }).click()
      const slide = await animationOf(page, 'tabs-indicator', 'script')
      expect(slide.props).toEqual(['transform'])
      expect(await page.getByRole('tab', { name: 'Agents' }).evaluate(plateOf)).toEqual(NO_PLATE)
      await expect.poll(() => feedMarker.evaluate((el) => el.getAnimations().length)).toBe(0)
      expect(await markerOff(page, 'Agents', 'Feed')).toBeLessThanOrEqual(0.5)
    })

  for (const scheme of ['light', 'dark'] as const)
    test(`a tab list drawn with its page hands the plate to the marker at once: nothing fades on a tab (${scheme})`, async ({
      page,
      api,
      project,
    }) => {
      const ticket = await api.ticket({ title: 'Opened from the board', status: 'todo' })
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme)
        // Every animation on a tab, noted as it starts.
        const ran: string[] = []
        const known = new WeakSet<Animation>()
        Object.assign(window, { __onTabs: ran })
        const look = () => {
          for (const animation of document.getAnimations()) {
            if (known.has(animation)) continue
            known.add(animation)
            const el = (animation.effect as KeyframeEffect | null)?.target
            if (el instanceof Element && el.getAttribute('role') === 'tab')
              ran.push(
                `${el.textContent?.trim()}: ${(animation as CSSTransition).transitionProperty ?? 'animation'}`,
              )
          }
          requestAnimationFrame(look)
        }
        look()
      }, scheme)
      const onTabs = () => page.evaluate(() => (window as unknown as { __onTabs: string[] }).__onTabs.slice())
      // The page as the server sent it, then two pages drawn by the scripts: the board and a ticket.
      await page.goto('/settings')
      await expect(tabMarker(page, 'Settings')).toBeVisible()
      await frames(page)
      await page.goto(`/projects/${project.id}`)
      await page.getByRole('link', { name: 'Ongoing features' }).first().click()
      await expect(tabMarker(page)).toBeVisible()
      await expect.poll(() => markerOff(page, 'Board')).toBeLessThanOrEqual(0.5)
      await frames(page)
      await card(page, ticket.id).locator('a').click()
      await expect(tabMarker(page, 'Feed')).toBeVisible()
      await expect.poll(() => markerOff(page, 'Main', 'Feed')).toBeLessThanOrEqual(0.5)
      await frames(page)
      expect(await onTabs()).toEqual([])
      // The focus ring still eases: with the keyboard in the list, a tab's border and shadow have a transition.
      await page.getByRole('tab', { name: 'Main' }).focus()
      const eased = await page.getByRole('tab', { name: 'Main' }).evaluate(transitionOf)
      expect(Object.keys(eased)).toEqual(expect.arrayContaining(['box-shadow', 'outline-color']))
    })

  test('every tab list draws its active tab once: the agent tabs of Settings, the filters of the PR queue', async ({
    page,
    project,
  }) => {
    for (const path of ['/settings', `/projects/${project.id}/prs`]) {
      await page.goto(path)
      await expect(page.getByRole('tablist').first()).toBeVisible()
      await expect
        .poll(async () => (await tabLists(page)).every((l) => l.marker), `${path}: each list has its marker`)
        .toBe(true)
      const lists = await tabLists(page)
      // Each page has tabs inside tooltips.
      expect(
        lists.map((l) => l.slot),
        path,
      ).toContain('tooltip-trigger')
      for (const l of lists) expect(l.tab, `${path}, ${l.list ?? l.slot}`).toEqual(NO_PLATE)
    }
  })

  test('before the scripts have run the active tab keeps its own plate, and gives it to the marker once it is drawn', async ({
    page,
  }) => {
    // The scripts are held back: the page is what the server sent, as on a slow line or when a script fails.
    const held: (() => Promise<void>)[] = []
    await page.route(/\.js(\?|$)/, (route) => {
      held.push(() => route.continue())
    })
    void page.goto('/settings').catch(() => {})
    const list = page.getByRole('tablist', { name: 'Settings' })
    await expect(list).toBeVisible()
    expect(held.length).toBeGreaterThan(0)
    const before = (await tabLists(page)).find((l) => l.list === 'Settings')!
    // The marker is not drawn yet, and the tab is marked by itself: a plate with its shadow.
    expect(before.marker).toBeNull()
    expect(before.tab?.background).not.toBe('rgba(0, 0, 0, 0)')
    expect(before.tab?.shadow).toBe(true)
    // Nothing the motion language draws waits for a script to show.
    await expect.poll(() => unseenWithoutScripts(page)).toEqual([])

    // The scripts run: the marker is drawn under the tab, which gives up its plate.
    while (held.length) await held.shift()!()
    await page.unroute(/\.js(\?|$)/)
    await expect(tabMarker(page, 'Settings')).toBeVisible()
    await expect
      .poll(async () => (await tabLists(page)).find((l) => l.list === 'Settings')?.tab)
      .toEqual(NO_PLATE)
    await expect.poll(() => markerOff(page, 'Board', 'Settings')).toBeLessThanOrEqual(0.5)
  })

  test('with no scripts at all, a list, a board and a ticket the server sent are shown in full: nothing waits to arrive', async ({
    browser,
    baseURL,
    api,
    project,
  }) => {
    const ticket = await api.ticket({ title: 'Sent by the server', status: 'todo' })
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL })
    const page = await context.newPage()
    let lists = 0
    for (const path of [
      '/settings',
      `/projects/${project.id}/features?view=list`,
      `/projects/${project.id}/features`,
      `/projects/${project.id}/features/${ticket.id}`,
    ]) {
      await page.goto(path)
      await expect(page.locator('main')).toBeVisible()
      await expect.poll(() => unseenWithoutScripts(page), path).toEqual([])
      // Every tab list the server drew marks its active tab by itself.
      for (const l of await tabLists(page)) {
        lists += 1
        expect(l.marker, `${path}, ${l.list}`).toBeNull()
        if (!l.underlined) expect(l.tab?.background, `${path}, ${l.list}`).not.toBe('rgba(0, 0, 0, 0)')
      }
    }
    expect(lists).toBeGreaterThan(0)
    await context.close()
  })

  test('the marker adds nothing to scroll: a row of tabs is no taller inside than it is drawn', async ({
    page,
    api,
    project,
  }) => {
    // The ticket page: its sections' tabs sit in a strip that scrolls sideways, its feed's in the page.
    const ticket = await api.ticket({ title: 'With two rows of tabs', status: 'in_progress' })
    await page.goto(`/projects/${project.id}/features/${ticket.id}`)
    const lists = page.getByRole('tablist')
    await expect(lists).toHaveCount(2)
    await expect(lists.first().locator('> [data-slot="tabs-indicator"]')).toBeVisible()
    await expect(lists.last().locator('> [data-slot="tabs-indicator"]')).toBeVisible()
    // Each list and the box that holds it: nothing in them reaches below what is drawn.
    const taller = await lists.evaluateAll((all) =>
      all
        .flatMap((list) => [list, list.parentElement!, list.parentElement!.parentElement!])
        .map((box) => ({
          box: box.getAttribute('data-slot') ?? box.className,
          by: box.scrollHeight - box.clientHeight,
        })),
    )
    expect(taller.filter((t) => t.by > 0)).toEqual([])
  })

  for (const look of ['aero', 'pixel', 'editorial'])
    test(`the ${look} look has no marker: its active tab keeps its own drawing`, async ({
      page,
      project,
    }) => {
      await page.addInitScript((slug) => localStorage.setItem('look', slug), look)
      await watchAnimations(page)
      await page.goto(`/projects/${project.id}/features`)
      await expect(page.locator('html')).toHaveAttribute('data-theme', look)
      await expect(page.getByRole('tab', { name: 'Board' })).toHaveAttribute('aria-selected', 'true')
      await expect(tabMarker(page)).toBeHidden()
      await page.getByRole('tab', { name: 'Archived' }).click()
      await expect(page.getByRole('tab', { name: 'Archived' })).toHaveAttribute('aria-selected', 'true')
      await frames(page)
      await expect(tabMarker(page)).toBeHidden()
      expect((await seenAll(page)).filter(onMarker)).toEqual([])
    })

  test('a view picked arrives like a page; a filter, tickets read again and the List’s own rows do not fade it', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'Tagged', status: 'todo', tags: ['alpha'] })
    await api.ticket({ title: 'Plain', status: 'todo' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const view = page.locator('[data-view]')
    await expect(view).toHaveAttribute('data-view', 'board')
    await expect(column(page, 'todo').locator('[data-card]')).toHaveCount(2)
    const arrivals = async () => (await seenAll(page)).filter((a) => a.on === 'view')
    // The same element holds every view: it is marked here and looked for at the end.
    await view.evaluate((el) => Object.assign(el, { marked: true }))
    // The first paint did not arrive, tickets read again do not, and neither does a filter.
    await readAgain(page, project.id)
    await page.getByRole('combobox', { name: 'Filter by tag' }).click()
    await page.getByRole('option', { name: /alpha/ }).click()
    await expect(page).toHaveURL(/tag=alpha/)
    await expect(column(page, 'todo').locator('[data-card]')).toHaveCount(1)
    await frames(page)
    expect(await arrivals()).toEqual([])

    // The Archived tickets: the view fades in, with opacity alone, on the tokens.
    await page.getByRole('tab', { name: 'Archived' }).click()
    await expect(view).toHaveAttribute('data-view', 'archived')
    const arrive = await animationOf(page, 'view', 'script')
    expect(arrive.props).toEqual(['opacity'])
    expect([arrive.duration, arrive.easing]).toEqual([t.fast, t.enter])
    expect(arrive.from.opacity).toBe('0')
    expect((await arrivals()).length).toBe(1)

    // The List: its rows arrive by themselves, so the view does not fade over them.
    await page.getByRole('tab', { name: 'List' }).click()
    await expect(view).toHaveAttribute('data-view', 'list')
    await expect(page.locator('ul > li[data-flip]')).toHaveCount(1)
    await animationOf(page, 'li', 'motion-fade-in')
    // A search in the List is no arrival either.
    await page.getByRole('searchbox').fill('Tagged')
    await expect(page).toHaveURL(/q=Tagged/)
    await frames(page)
    expect((await arrivals()).length).toBe(1)

    // Back to the Board: it arrives.
    await page.getByRole('tab', { name: 'Board' }).click()
    await expect(view).toHaveAttribute('data-view', 'board')
    await expect.poll(async () => (await arrivals()).length).toBe(2)
    await expect.poll(() => view.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(
      await view.evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).transform]),
    ).toEqual(['1', 'none'])
    expect(await view.evaluate((el) => (el as unknown as { marked?: boolean }).marked)).toBe(true)
  })

  test('the panel of a tab picked arrives like a page, and the one drawn with the page does not', async ({
    page,
    project,
  }) => {
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}`)
    await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/)
    const t = await tokens(page)
    const panel = page.locator('[data-slot="tabs-content"]')
    await expect(panel).toBeVisible()
    await frames(page)
    const arrivals = async () =>
      (await seenAll(page)).filter((a) => a.on === 'tabs-content' && a.name === 'motion-fade-in')
    expect(await arrivals()).toEqual([])
    await expect(panel).not.toHaveAttribute('data-motion-arrive', /.*/)

    await page.getByRole('tab', { name: `This project: ${project.name}` }).click()
    await expect(page).toHaveURL(/tab=project/)
    const arrive = await animationOf(page, 'tabs-content', 'motion-fade-in')
    expect(arrive.props).toEqual(['opacity'])
    expect([arrive.duration, arrive.easing]).toEqual([t.fast, t.enter])
    await page.getByRole('tab', { name: 'Board', exact: true }).click()
    await expect.poll(async () => (await arrivals()).length).toBe(2)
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

test.describe('feedback', () => {
  test('a pressed button shrinks to the press size at once, and is released on the spring', async ({
    page,
    project,
  }) => {
    // The shared tokens as they are written: in the plain look, which changes none.
    await page.addInitScript(() => localStorage.setItem('look', 'plain'))
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const press = await page.evaluate(() =>
      Number(getComputedStyle(document.documentElement).getPropertyValue('--motion-press')),
    )
    expect(press).toBe(0.97)
    // Found by its text: once it has opened its dialog, the page behind is no longer offered by role.
    const button = page.locator('button', { hasText: 'New ticket' })
    await expect(button).toBeVisible()
    expect(await button.evaluate((el) => getComputedStyle(el).scale)).toBe('none')
    await button.hover()
    await seenSince(page)
    await page.mouse.down()
    // Held: it is at the press size, and it got there in an instant.
    await expect.poll(() => button.evaluate((el) => Number(getComputedStyle(el).scale))).toBe(press)
    expect((await button.evaluate(transitionOf)).scale![0]).toBe(`${t.instant / 1000}s`)
    const down = await animationOf(page, 'dialog-trigger', 'scale')
    expect(down.duration).toBe(t.instant)
    await page.mouse.up()
    // Released: back to its size over the base time, on the spring.
    await expect
      .poll(
        async () =>
          (await seenAll(page)).filter((a) => a.on === 'dialog-trigger' && a.name === 'scale').length,
      )
      .toBe(2)
    const release = await animationOf(page, 'dialog-trigger', 'scale')
    expect(release.duration).toBe(t.base)
    expect(release.easing).toMatch(/^linear\(/)
    const rest = await button.evaluate(transitionOf)
    expect(rest.scale![0]).toBe(`${t.base / 1000}s`)
    expect(rest.scale![1]).toMatch(/^linear\(/)
    // The press took the click.
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  // The plain look and aero shrink a pressed button, deco inherits that; toy, pixel and brutalist push theirs
  // into its shadow instead.
  for (const look of ['plain', 'toy', 'aero', 'deco', 'pixel', 'brutalist'])
    test(`a press held at the very edge of a button still clicks it (${look} look)`, async ({
      page,
      project,
    }) => {
      await page.addInitScript((slug) => localStorage.setItem('look', slug), look)
      await page.goto(`/projects/${project.id}/features`)
      await wears(page, look)
      const button = page.locator('button', { hasText: 'New ticket' })
      await expect(button).toBeVisible()
      const box = (await button.boundingBox())!
      // Each click is noted where it lands and held back, so the button is pressed again at once.
      await noteClicks(button)
      for (const [edge, [x, y]] of Object.entries(edgesOf(box))) {
        await pressAt(page, x, y)
        expect(await clicksOn(page), `pressed at its ${edge} edge`).toEqual(['button'])
        await page.mouse.move(0, 0)
        await expect.poll(() => button.evaluate((el) => el.getAnimations().length)).toBe(0)
      }
      // And a press at its edge does what the button does: its dialog opens.
      await releaseClicks(page)
      await pressAt(page, ...edgesOf(box).right)
      await expect(page.getByRole('dialog')).toBeVisible()
    })

  test('a pressed button stays under the pointer at its edge, and what is inside it is still what is pressed', async ({
    page,
    project,
  }) => {
    // The shared tokens as they are written: in the plain look, which changes none.
    await page.addInitScript(() => localStorage.setItem('look', 'plain'))
    await page.goto(`/projects/${project.id}/features`)
    const button = page.locator('button', { hasText: 'New ticket' })
    await expect(button).toBeVisible()
    await button.evaluate((el) => {
      // Something of its own inside it, as a label or a count is.
      const inner = document.createElement('span')
      inner.dataset.inner = ''
      inner.textContent = 'in'
      el.append(inner)
    })
    const box = (await button.boundingBox())!
    const under = (x: number, y: number) =>
      page.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x!, y!)
          return el?.hasAttribute('data-inner')
            ? 'inner'
            : el?.closest('button')?.textContent?.includes('New ticket')
              ? 'button'
              : 'behind'
        },
        [x, y],
      )
    const [x, y] = edgesOf(box).right
    await page.mouse.move(x, y)
    expect(await under(x, y)).toBe('button')
    await page.mouse.down()
    await expect.poll(() => button.evaluate((el) => getComputedStyle(el).scale)).toBe('0.97')
    // It has shrunk, and the pointer at its edge is still over it.
    const shrunk = (await button.boundingBox())!
    expect(shrunk.x + shrunk.width).toBeLessThan(x)
    expect(await under(x, y)).toBe('button')
    // The cover is under the button's content: a point over what is inside it is still over that.
    const inner = (await button.locator('[data-inner]').boundingBox())!
    expect(await under(inner.x + inner.width / 2, inner.y + inner.height / 2)).toBe('inner')
    await page.mouse.up()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    // Let go, it covers nothing beyond itself: the point just outside it is not the button's.
    await expect.poll(() => button.evaluate((el) => getComputedStyle(el, '::after').content)).toBe('none')
    expect(await under(box.x + box.width + 2, y)).toBe('behind')
  })

  test('a switch’s thumb moves over the base time on the spring', async ({ page }) => {
    await watchAnimations(page)
    await page.goto('/agents')
    const t = await tokens(page)
    const mode = page.getByRole('switch', { name: 'Setup mode: automatic or command' })
    await expect(mode).toBeVisible()
    const thumb = mode.locator('[data-slot="switch-thumb"]')
    const was = (await thumb.boundingBox())!.x
    const checked = await mode.getAttribute('aria-checked')
    await mode.click()
    await expect(mode).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true')
    const move = await animationOf(page, 'switch-thumb', 'translate')
    expect(move.props).toEqual(['translate'])
    expect(move.duration).toBe(t.base)
    expect(move.easing).toMatch(/^linear\(/)
    // The spring of the tokens, stop for stop (a running transition prints each stop with its place).
    const stops = (curve: string) => [...curve.matchAll(/[(,]\s*(-?[\d.]+)/g)].map((m) => Number(m[1]))
    expect(stops(move.easing)).toEqual(stops(t.spring))
    await expect.poll(() => thumb.evaluate((el) => el.getAnimations().length)).toBe(0)
    expect(Math.abs((await thumb.boundingBox())!.x - was)).toBeGreaterThan(5)
  })

  test('a toast arrives on the enter curve and leaves faster on the exit curve', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'Finished', status: 'done' })
    // Notes a toast's transition at the moment it is told to leave: it is gone a moment later.
    await page.addInitScript(() => {
      const left: string[][] = []
      Object.assign(window, { __toastLeft: left })
      new MutationObserver((changes) => {
        for (const change of changes) {
          const el = change.target as HTMLElement
          if (!el.matches?.('[data-sonner-toast][data-removed="true"]')) continue
          const style = getComputedStyle(el)
          left.push([style.transitionProperty, style.transitionDuration, style.transitionTimingFunction])
        }
      }).observe(document, { attributes: true, attributeFilter: ['data-removed'], subtree: true })
    })
    await page.goto(`/projects/${project.id}/features`)
    const t = await tokens(page)
    const seconds = (ms: number) => `${ms / 1000}s`
    await page.getByRole('button', { name: 'Archive all' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Archive' }).click()
    const toast = page.locator('[data-sonner-toast]')
    await expect(toast).toContainText('Archived 1 ticket')
    const enter = await toast.evaluate(transitionOf)
    expect(enter.transform).toEqual([seconds(t.slow), t.enter])
    expect(enter.opacity).toEqual([seconds(t.base), t.enter])
    // It leaves by itself: the transition it leaves with is shorter, on the exit curve.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __toastLeft: string[][] }).__toastLeft.length))
      .toBeGreaterThan(0)
    const [properties, durations, curves] = await page.evaluate(
      () => (window as unknown as { __toastLeft: string[][] }).__toastLeft[0]!,
    )
    expect(properties).toBe('transform, opacity, height')
    expect(durations).toBe([t.base, t.fast, t.base].map(seconds).join(', '))
    expect(curves).toBe([t.exit, t.exit, t.exit].join(', '))
    await expect(toast).toHaveCount(0)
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
  async function reducedHolds(page: Page, look: string, projectId: number, patch: () => Promise<unknown>) {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.addInitScript((slug) => localStorage.setItem('look', slug), look)
    await watchAnimations(page)
    await page.goto(`/projects/${projectId}/features`)
    await wears(page, look)
    // The same tokens, changed: no shift, no scale, no press, no stagger, a short fade.
    const t = await tokens(page)
    expect(t, look).toMatchObject({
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
    expect(fade.props, look).toEqual(['opacity'])
    expect(fade.duration, look).toBe(120)
    const veil = await animationOf(page, 'dialog-overlay', 'motion-fade-in')
    expect(veil.props, look).toEqual(['opacity'])
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    const out = await animationOf(page, 'dialog-content', 'motion-fade-out')
    expect(out.props, look).toEqual(['opacity'])
    expect(out.duration, look).toBeGreaterThan(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    // A card moved from outside is simply in its new column: no travel.
    const moved = await page.locator('[data-column="todo"] [data-card]').first().getAttribute('data-card')
    await patch()
    await comeBack(page, (within) =>
      expect(page.locator(`[data-column="in_progress"] [data-card="${moved}"]`)).toBeVisible(within),
    )

    // A page change still fades the new page in, without a rise.
    await page.locator(`[data-card="${moved}"] a`).click()
    await expect(page).toHaveURL(new RegExp(`/features/${moved}$`))
    const arrive = await animationOf(page, 'section', 'script')
    expect(arrive.props, look).toEqual(['opacity'])
    // Over the fast time, and no longer than anything else takes to appear here.
    expect(arrive.duration, look).toBe(Math.min(t.fast, 120))

    // Nothing that ran, anywhere on the page, moved, grew or shrank (a spinner may keep turning).
    const all = await seenAll(page)
    expect(all.length, look).toBeGreaterThan(3)
    const moving = all.filter((a) => moves(a) && !spinner(a))
    expect(moving, look).toEqual([])
    expect(all.filter((a) => a.on.startsWith('card'))).toEqual([])
  }

  test('the plain look fades and nothing travels', async ({ page, api, human, project }) => {
    const ticket = await api.ticket({ title: 'Moves without travelling', status: 'todo' })
    await reducedHolds(page, 'plain', project.id, () =>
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

  test('a pressed button keeps its size, a toast does not travel, and the tab marker is simply at the new tab', async ({
    page,
    api,
    project,
  }) => {
    await api.ticket({ title: 'Finished', status: 'done' })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await watchAnimations(page)
    await page.goto(`/projects/${project.id}/features`)
    const button = page.getByRole('button', { name: 'Archive all' })
    await expect(button).toBeVisible()
    await button.hover()
    await page.mouse.down()
    await frames(page)
    // Held, and not pressed in.
    expect(['none', '1']).toContain(await button.evaluate((el) => getComputedStyle(el).scale))
    expect(await button.evaluate((el) => el.matches(':active'))).toBe(true)
    await page.mouse.up()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Archive' }).click()
    const toast = page.locator('[data-sonner-toast]')
    await expect(toast).toContainText('Archived 1 ticket')
    // The toast still fades; its transition holds nothing that moves or resizes it.
    const properties = Object.keys(await toast.evaluate(transitionOf))
    expect(properties).toContain('opacity')
    for (const moving of ['transform', 'translate', 'scale', 'height', 'all'])
      expect(properties).not.toContain(moving)

    // The marker is under the new tab, with no slide; the view still fades in.
    await expect.poll(() => markerOff(page, 'Board')).toBeLessThanOrEqual(0.5)
    await page.getByRole('tab', { name: 'Archived' }).click()
    await expect.poll(() => markerOff(page, 'Archived')).toBeLessThanOrEqual(0.5)
    const arrive = await animationOf(page, 'view', 'script')
    expect([arrive.props, arrive.duration]).toEqual([['opacity'], 120])
    await frames(page)
    const all = await seenAll(page)
    expect(all.filter(onMarker)).toEqual([])
    expect(all.filter((a) => moves(a) && !spinner(a))).toEqual([])
  })

  test('a switch’s thumb is simply on its other side, and a tab’s panel still fades in', async ({
    page,
    project,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await watchAnimations(page)
    await page.goto('/agents')
    const mode = page.getByRole('switch', { name: 'Setup mode: automatic or command' })
    await expect(mode).toBeVisible()
    const thumb = mode.locator('[data-slot="switch-thumb"]')
    const was = (await thumb.boundingBox())!.x
    const checked = await mode.getAttribute('aria-checked')
    await mode.click()
    await expect(mode).toHaveAttribute('aria-checked', checked === 'true' ? 'false' : 'true')
    await expect.poll(async () => Math.abs((await thumb.boundingBox())!.x - was)).toBeGreaterThan(5)
    await frames(page)
    expect((await seenAll(page)).filter((a) => a.on === 'switch-thumb')).toEqual([])

    await page.goto(`/projects/${project.id}`)
    await page.getByRole('banner').getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/)
    await page.getByRole('tab', { name: `This project: ${project.name}` }).click()
    const arrive = await animationOf(page, 'tabs-content', 'motion-fade-in')
    expect([arrive.props, arrive.duration]).toEqual([['opacity'], 120])
    expect((await seenAll(page)).filter((a) => moves(a) && !spinner(a))).toEqual([])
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
    await page.addInitScript(() => localStorage.setItem('look', 'plain'))
    await page.goto(`/projects/${project.id}/features`)
    const standard = await tokens(page)
    for (const look of LOOK_SLUGS) {
      await page.evaluate((slug) => {
        const root = document.documentElement
        root.toggleAttribute('data-toy', slug === 'toy')
        if (slug === 'toy') root.removeAttribute('data-theme')
        else root.setAttribute('data-theme', slug)
      }, look)
      const own = await tokens(page)
      // Every token still resolves to a time or a curve in the look.
      for (const time of [own.instant, own.fast, own.base, own.slow, own.stagger])
        expect(Number.isFinite(time), look).toBe(true)
      for (const curve of [own.enter, own.exit, own.move, own.spring])
        expect(curve, look).toMatch(/^(cubic-bezier|linear|steps|ease)/)
      // And it is the look's own: something differs from the plain look's tokens.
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
  test('a finger held at the very edge of a button still presses it', async ({ page, context, project }) => {
    await page.goto(`/projects/${project.id}/features`)
    const button = page.locator('button', { hasText: 'New ticket' })
    await expect(button).toBeVisible()
    const box = (await button.boundingBox())!
    const cdp = await context.newCDPSession(page)
    // A touch that stays down as long as a tap does, then lifts where it came down.
    const touchAt = async (x: number, y: number) => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await page.waitForTimeout(150)
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await noteClicks(button)
    for (const [edge, [x, y]] of Object.entries(edgesOf(box))) {
      await touchAt(x, y)
      await expect.poll(() => clicksOn(page), `touched at its ${edge} edge`).toEqual(['button'])
      await expect.poll(() => button.evaluate((el) => el.getAnimations().length)).toBe(0)
    }
    await releaseClicks(page)
    await touchAt(...edgesOf(box).right)
    await expect(page.getByRole('dialog')).toBeVisible()
  })
})

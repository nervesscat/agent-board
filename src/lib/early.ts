/**
 * What the reader does before the app has the page. The server sends the page drawn, and it can be read and pressed
 * from its first paint, but nothing answers until the scripts are in: on a phone or a busy machine for seconds. A
 * button pressed then did nothing, and words typed into a search were emptied as the app took the field over. So the
 * last press and what was typed are noted by a script in the head, and handed on as the app takes what they were
 * made on.
 */
interface Early {
  /** `sure`: the app did not answer the press itself. */
  press: { el: HTMLElement; at: number; sure: boolean } | null
  /** `was`: what the field held as the page came, which the app puts back in it. */
  typed: { el: HTMLInputElement; value: string; was: string; at: number } | null
  /** Called for a press or words noted while the app takes the page over, part by part. */
  wake: () => void
  stop: () => void
}

/**
 * Run inline in the page's head. Links are left alone: the browser follows them by itself. A press on a part the app
 * has not taken yet can make it take that part at once and answer: that press is over, and not made again.
 *
 * A string, not a function's source: the bundler may wrap a function's inner ones in helpers of its own.
 */
export const KEEP_EARLY = `(function () {
  var early = { press: null, typed: null, wake: function () {} }
  function taken(el) {
    return Object.keys(el).some(function (k) { return k.indexOf('__reactProps') === 0 })
  }
  function click(e) {
    if (!e.isTrusted || !e.target.closest) return
    var el = e.target.closest('a[href], button, [role="combobox"], [role="tab"]')
    early.press = null
    if (!el || taken(el) || el.matches('a[href], [type="submit"], :disabled')) return
    var press = (early.press = { el: el, at: Date.now(), sure: false })
    setTimeout(function () {
      if (!taken(el)) press.sure = true
      else if (early.press === press) early.press = null
    })
    early.wake()
  }
  function input(e) {
    var el = e.target
    if (!el.matches('input[type="search"], input[type="text"]') || taken(el)) return
    early.typed = { el: el, value: el.value, was: el.getAttribute('value') || '', at: Date.now() }
    early.wake()
  }
  early.stop = function () {
    window.removeEventListener('click', click, true)
    window.removeEventListener('input', input, true)
    delete window.early
  }
  window.addEventListener('click', click, true)
  window.addEventListener('input', input, true)
  window.early = early
})()`

/** How long a press is good for, and the page is listened to: after that the reader has given up on it. */
const GOOD_MS = 15_000

/** React has drawn the element, and its handlers are on it. */
const taken = (el: Element) => Object.keys(el).some((k) => k.startsWith('__reactProps'))

const over = ({ el, at }: { el: HTMLElement; at: number }) => !el.isConnected || Date.now() - at > GOOD_MS

/** Hands on what was done before the app had the page, each once the part it was done on is the app's. */
export function replayEarly() {
  const early = (window as { early?: Early }).early
  if (!early) return
  let waiting = false
  const step = () => {
    const { press, typed } = early
    const held = typed?.el.value
    if (typed && (over(typed) || (held !== typed.value && held !== typed.was))) early.typed = null
    else if (typed && taken(typed.el) && held !== typed.value) {
      // Put back as it came as the app took it, which can be a moment after its props are on it. Through the element's own
      // setter: React keeps one on the field, and would not hear of the change.
      early.typed = null
      const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
      own.set!.call(typed.el, typed.value)
      typed.el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    if (press && over(press)) early.press = null
    else if (press?.sure && taken(press.el)) {
      early.press = null
      press.el.click()
    }
    waiting = Boolean(early.press ?? early.typed)
    if (waiting) requestAnimationFrame(step)
  }
  early.wake = () => {
    if (waiting) return
    waiting = true
    requestAnimationFrame(step)
  }
  early.wake()
  setTimeout(early.stop, GOOD_MS)
}

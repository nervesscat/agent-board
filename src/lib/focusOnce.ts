/**
 * Gives the focus to an element that is no stop of its own (a heading, the page's main): it has a tabindex only for as
 * long as it holds this focus, so a click on it leaves the focus on the body as before.
 */
export function focusOnce(el: HTMLElement, options?: FocusOptions) {
  const release = () => {
    el.removeAttribute('tabindex')
    el.removeEventListener('blur', release)
  }
  el.setAttribute('tabindex', '-1')
  el.addEventListener('blur', release)
  el.focus(options)
  // It could not take the focus (not rendered): nothing is left focusable behind it.
  if (document.activeElement !== el) release()
}

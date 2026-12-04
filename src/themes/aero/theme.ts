/**
 * What a theme picker needs to know about this theme. The look itself is the CSS beside this file
 * (index.css), scoped under `[data-theme='aero']` on the root; nothing here runs on the page.
 */
export const aero = {
  /** The value of `data-theme` on the root. */
  name: 'aero',
  label: 'Aero glass',
  /**
   * The top bar's colour at its upper edge, with the default primary colour: for the browser's own
   * chrome (`<meta name="theme-color">`), by colour scheme.
   */
  themeColor: { light: '#e5f8ff', dark: '#04364e' },
} as const

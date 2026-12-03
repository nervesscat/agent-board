/**
 * What a theme picker needs to know about Chalk. The look itself is all in `chalk.css`, scoped under
 * `[data-theme='chalk']`; nothing here runs.
 */
export const chalk = {
  /** The value of `data-theme` on the root. */
  name: 'chalk',
  label: 'Chalk',
  /** The page background in each scheme, for the browser's own chrome (`<meta name="theme-color">`). */
  themeColor: { light: '#ede9f1', dark: '#1b3229' },
} as const

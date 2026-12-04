/**
 * What a theme picker needs to know about Chalk. The look itself is all in `chalk.css`, scoped under
 * `[data-theme='chalk']`; nothing here runs. `themeColor` is the page background in each scheme, for
 * the browser's own chrome (`<meta name="theme-color">`).
 */
export const theme = {
  slug: 'chalk',
  label: 'Chalk',
  description: 'Chalk strokes on a dark board, with hand-drawn edges.',
  themeColor: { light: '#ede9f1', dark: '#1b3229' },
} as const

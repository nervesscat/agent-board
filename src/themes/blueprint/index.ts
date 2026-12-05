/**
 * What a theme picker needs to know of this theme. The look itself is `theme.css`, on while `<html>`
 * carries `data-theme="blueprint"`; the user's colour goes in as `--user-primary` on `<html>`.
 */
export const theme = {
  /** The value of `data-theme`. */
  slug: 'blueprint',
  label: 'Blueprint',
  description: 'Technical drawing on blue paper: grid lines, mono labels and hairline strokes.',
  /** The sheet's colour in each scheme (`--background`), for the browser's own chrome: the phone's status bar. */
  themeColor: { light: '#f2f6fa', dark: '#052652' },
} as const

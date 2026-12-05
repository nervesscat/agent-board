/**
 * What a theme picker needs to know about this theme, besides its stylesheet (index.css): the value of
 * `data-theme` that turns it on, the name to show, a one-line description, and the colour a phone's
 * status bar takes in each mode (`<meta name="theme-color">`, which CSS cannot set). They are the
 * theme's `--background`.
 */
export const theme = {
  slug: 'synthwave',
  label: 'Synthwave',
  description: 'A neon sunset, a perspective grid and glowing edges.',
  themeColor: { light: '#ffe9f4', dark: '#0f0a20' },
} as const

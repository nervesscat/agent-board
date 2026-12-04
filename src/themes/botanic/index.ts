/**
 * Greenhouse: what a theme picker needs to list the theme and to tint the browser's own chrome. The look
 * itself is `botanic.css`, on wherever the root carries `data-theme="botanic"`.
 */
export const botanic = {
  name: 'botanic',
  label: 'Greenhouse',
  /** Each matches the theme's `--background`. */
  themeColor: { light: '#f1f5e4', dark: '#062330' },
} as const

/**
 * The Zen theme, for whatever picks themes: its name on `<html data-theme>`, the label to show for it
 * and the colour of the phone's status bar per scheme, which matches the theme's `--background`. Its
 * styles are `zen.css`, imported by `src/styles.css`; nothing else in the app refers to it.
 */
export const zen = {
  name: 'zen',
  label: 'Zen',
  themeColor: { light: '#efeeea', dark: '#181f36' },
} as const

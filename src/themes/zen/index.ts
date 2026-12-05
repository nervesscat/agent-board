/**
 * The Zen theme, for whatever picks themes: its slug on `<html data-theme>`, the label to show for it,
 * a one-line description, and the colour of the phone's status bar per scheme, which matches the
 * theme's `--background`. Its styles are `zen.css`, imported by `src/styles.css`; nothing here runs.
 */
export const theme = {
  slug: 'zen',
  label: 'Zen',
  description: 'Quiet paper and ink, generous space and slow, soft motion.',
  themeColor: { light: '#efeeea', dark: '#181f36' },
} as const

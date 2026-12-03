import css from './zen.css?url'
import pigments from './pigments.css?url'

/**
 * The Zen theme: its name on `<html data-theme>`, its stylesheets (loaded after the app's own) and the
 * colour of the phone's status bar per scheme, which matches the theme's `--background`.
 */
export const zen = {
  name: 'zen',
  stylesheets: [css, pigments],
  themeColor: { light: '#efeeea', dark: '#181f36' },
} as const

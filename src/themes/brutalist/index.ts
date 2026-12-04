/**
 * What a theme picker needs to know of this theme. The look itself is theme.css, scoped under
 * [data-theme='brutalist']; themeColor is the page's background by day and by night, for the phone's
 * status bar.
 */
export const theme = {
  name: 'brutalist',
  label: 'Neo-brutalist',
  themeColor: { light: '#e6e8ea', dark: '#17181a' },
} as const

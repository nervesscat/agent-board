/**
 * Retro desktop, as a picker would list it: the value of `data-theme` on <html>, the name shown, and
 * the colour of the phone's status bar in each scheme (the taskbar's face). The look itself is
 * `theme.css`; this file changes nothing on the page.
 */
export const retroOs = {
  name: 'retro-os',
  label: 'Retro desktop',
  themeColor: { light: '#bec1c6', dark: '#000000' },
} as const

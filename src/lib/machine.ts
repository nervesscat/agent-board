/** Whether the keys are a Mac's: ⌘ where others have Ctrl. */
export const onMac = () => typeof navigator !== 'undefined' && /^(Mac|iP)/.test(navigator.platform)

/** Whether the page runs inside the desktop app, which has no bar of the browser around it. */
export const inDesktopApp = () => typeof navigator !== 'undefined' && /Electron/i.test(navigator.userAgent)

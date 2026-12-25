import { definePlugin } from 'nitro'

import { guardStaticFiles } from '../staticFiles'

// The built board only: under `vite dev` Vite serves these files, behind devEntrance.ts, and Nitro has none.
export default definePlugin((nitroApp) => {
  if (nitroApp.h3) guardStaticFiles(nitroApp.h3)
})

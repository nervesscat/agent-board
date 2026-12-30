import { toast } from 'sonner'

import { shared } from '#/i18n'

/** Puts a text on the clipboard and says so; false, with the reason, where the browser does not allow it. */
export async function copyText(text: string, what = shared.t('connect.copied')) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(what)
    return true
  } catch {
    toast.error(shared.t('connect.browserNoCopy'))
    return false
  }
}

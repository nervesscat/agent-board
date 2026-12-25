import { Paperclip } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { takerOfPage } from '#/lib/pageDrop'
import { anyWindowOpen } from '#/lib/windows'

/**
 * Files dragged over the board and let go beside every field that takes them. The browser would open the file by
 * itself, in this tab or another; a ticket's page gives it to its new post instead, and says so while it is over the
 * page. Where nothing takes it, or under an open window, the pointer says no and nothing happens.
 */
export function StrayDrops() {
  const { t } = useTranslation()
  const [over, setOver] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => {
    const taker = () => (anyWindowOpen() ? undefined : takerOfPage())
    const show = (on: boolean) => {
      clearTimeout(timer.current)
      setOver(on)
      // A drag that leaves the window sends nothing: it is over once no more of it is heard.
      if (on) timer.current = setTimeout(() => setOver(false), 600)
    }
    // A field's own zone has taken the event by now: it reaches the window last.
    const stray = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files') && !e.defaultPrevented
    const onDragOver = (e: DragEvent) => {
      if (!stray(e)) return show(false)
      e.preventDefault()
      const take = taker()
      e.dataTransfer!.dropEffect = take ? 'copy' : 'none'
      show(!!take)
    }
    const onDrop = (e: DragEvent) => {
      show(false)
      if (!stray(e)) return
      e.preventDefault()
      taker()?.(Array.from(e.dataTransfer!.files))
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])
  if (!over) return null
  return (
    <div
      data-testid="stray-drop"
      className="pointer-events-none fixed inset-2 z-50 flex items-end justify-center rounded-xl border-2 border-dashed border-primary/60 p-6"
    >
      <span className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm font-medium text-primary-foreground shadow-md">
        <Paperclip className="size-4" aria-hidden /> {t('files.dropOnPage')}
      </span>
    </div>
  )
}

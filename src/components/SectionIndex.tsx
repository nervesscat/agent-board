import { useLocation } from '@tanstack/react-router'
import { type RefObject, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#/components/ui/select'
import { cn } from '#/lib/utils'

interface Section {
  id: string
  title: string
}

/** The sections drawn in `root` now, each by the id a link to it uses: the block's an h2 heads alone, else its own. */
const sectionsOf = (root: HTMLElement): Section[] =>
  Array.from(root.querySelectorAll('h2')).flatMap((heading) => {
    const block = heading.parentElement?.closest('[id]')
    const alone = block && root.contains(block) && block.querySelectorAll('h2').length === 1
    const id = alone ? block.id : heading.id
    return id ? [{ id, title: heading.textContent?.trim() ?? '' }] : []
  })

/** How far down the window a section's heading is once it is the one being read: under the stuck top bar. */
const READING_PX = 120

/**
 * The sections of a long page, and the one being read. They are read from the page itself, whose parts are drawn
 * as their data comes, so a section added or left out needs nothing here. `goneTo`: the one gone to by its link, null
 * on a page opened at its top.
 */
export function useSections(root: RefObject<HTMLElement | null>) {
  const hash = useLocation({ select: (l) => l.hash })
  const [sections, setSections] = useState<Section[]>([])
  const [reading, setReading] = useState<string | null>(null)
  const [goneTo, setGoneTo] = useState<string | null>(null)
  useEffect(() => {
    const el = root.current
    if (!el) return
    let frame = 0
    const look = () => {
      frame = 0
      const now = sectionsOf(el)
      setSections((was) => (JSON.stringify(was) === JSON.stringify(now) ? was : now))
      const passed = now.filter(
        (s) => document.getElementById(s.id)!.getBoundingClientRect().top <= READING_PX,
      )
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2
      const read = (atEnd && window.scrollY > 0 ? now.at(-1) : (passed.at(-1) ?? now[0]))?.id ?? null
      setReading(read)
      // The section the address names, while it is on the screen; scrolled past it, the one being read.
      const named = now.find((s) => s.id === window.location.hash.slice(1))?.id
      const box = named && document.getElementById(named)!.getBoundingClientRect()
      setGoneTo(!named ? null : box && box.top < window.innerHeight && box.bottom > READING_PX ? named : read)
    }
    const soon = () => {
      frame ||= requestAnimationFrame(look)
    }
    look()
    const drawn = new MutationObserver(soon)
    drawn.observe(el, { childList: true, subtree: true })
    window.addEventListener('scroll', soon, { passive: true })
    window.addEventListener('resize', soon)
    return () => {
      cancelAnimationFrame(frame)
      drawn.disconnect()
      window.removeEventListener('scroll', soon)
      window.removeEventListener('resize', soon)
    }
  }, [root, hash])
  return { sections, reading, goneTo }
}

type Props = Omit<ReturnType<typeof useSections>, 'goneTo'> & {
  /** Puts the section in the address, whose page brings it into view. */
  onPick: (id: string) => void
  className?: string
}

/** Goes to a section. One the address has already is no new arrival to the page, so it is brought back into view here. */
function useGo(onPick: (id: string) => void) {
  const hash = useLocation({ select: (l) => l.hash })
  return (id: string) => {
    if (hash === id) document.getElementById(id)?.scrollIntoView({ block: 'start' })
    else onPick(id)
  }
}

/** Beside the page, where there is room: every section in sight while the page scrolls. */
export function SectionList({ sections, reading, onPick, className }: Props) {
  const { t } = useTranslation()
  const go = useGo(onPick)
  if (sections.length < 2) return null
  return (
    <nav aria-label={t('sectionIndex.title')} className={cn('text-sm', className)}>
      <p aria-hidden className="mb-2 text-xs font-medium text-muted-foreground">
        {t('sectionIndex.title')}
      </p>
      <ul className="border-l">
        {sections.map((s) => (
          <li key={s.id}>
            <a
              href={`#${s.id}`}
              aria-current={reading === s.id ? 'location' : undefined}
              onClick={(e) => {
                // A new tab or window opens the address itself.
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                e.preventDefault()
                go(s.id)
              }}
              className={cn(
                '-ml-px block border-l px-3 py-1 transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                reading === s.id
                  ? 'border-foreground font-medium text-foreground'
                  : 'border-transparent text-muted-foreground',
              )}
            >
              {s.title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}

/** Over the page, where there is not: one row, as the page picker of a project is on a phone. */
export function SectionPicker({ sections, onPick, className }: Props) {
  const { t } = useTranslation()
  const go = useGo(onPick)
  if (sections.length < 2) return null
  return (
    <div className={className}>
      <Select
        value={null}
        onValueChange={(id: string | null) => id && go(id)}
        items={Object.fromEntries(sections.map((s) => [s.id, s.title]))}
      >
        <SelectTrigger className="w-full" aria-label={t('sectionIndex.title')}>
          <SelectValue placeholder={t('sectionIndex.title')} />
        </SelectTrigger>
        <SelectContent>
          {sections.map((s) => (
            <SelectItem key={s.id} value={s.id}>
              {s.title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

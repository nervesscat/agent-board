import { Plus, X } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { Tag } from '#/components/Tag'
import { Tip } from '#/components/ui/tooltip'
import { hasGitSide } from '#/lib/kinds'
import { useProject } from '#/lib/project'
import {
  addTags,
  MAX_TAG_LENGTH,
  MAX_TAGS,
  matchTags,
  overTagLimits,
  tagChoices,
  tagParts,
  tagTooLong,
} from '#/lib/tags'
import { cn } from '#/lib/utils'

/**
 * Tags as chips inside one field, with the text being typed after them. Enter, a comma or leaving
 * the field for another control turns the text into chips (a switch to another window keeps it);
 * text pasted at once is split on its commas. A tag already there in any casing is not added again.
 * × removes a chip, and Backspace in the empty text the last one. Enter with no text is left to the
 * form, so it still submits. `text` is what is typed and not yet a chip: a form saves it too
 * (`addTags(value, text)`), so nothing typed is lost.
 *
 * Tags past the server's limits (`overTagLimits`) are not refused here: the field turns invalid, as
 * an `aria-invalid` input does, a line under it says which limit, and a chip too long is marked. The
 * form is the one to hold back its submit meanwhile.
 *
 * `choices` show as chips under the field (`useTagChoices`), those the text being typed soft-matches
 * (`matchTags`): a click adds that tag as it is spelled there, and the chip and the typed text go. Pressing
 * one keeps the focus where it is, and one taken from the keyboard gives it back to the text, so the field
 * is not left. Tab from the text to a chip does not turn the text into a tag first: the chip takes it.
 */
export function TagsInput({
  id,
  value,
  onChange,
  text,
  onTextChange,
  placeholder,
  className,
  choices = [],
  'aria-label': ariaLabel,
}: {
  /** The text input's, for a `<Label htmlFor>`. */
  id?: string
  value: string[]
  onChange: (tags: string[]) => void
  text: string
  onTextChange: (text: string) => void
  placeholder?: string
  className?: string
  /** Tags offered as chips under the field, none of them in `value`. */
  choices?: string[]
  'aria-label'?: string
}) {
  const { t } = useTranslation()
  const input = useRef<HTMLInputElement>(null)
  const over = overTagLimits(value, text)
  const invalid = over.tooMany || over.tooLong
  const offered = matchTags(choices, text)
  const messageId = useId()
  const chips = useRef<HTMLDivElement>(null)
  // The latest props, for a commit that runs after the render that scheduled it (after a reset too).
  const latest = useRef({ value, text, onChange, onTextChange })
  latest.current = { value, text, onChange, onTextChange }
  // A comma typed ends the tag before it, and what follows it is still being written; text pasted (or filled in) at
  // once is all tags.
  const take = (next: string, typed: boolean) => {
    const parts = tagParts(next)
    if (parts.length === 1) return onTextChange(next)
    const rest = typed ? parts.pop()! : ''
    onChange(addTags(value, parts.join(',')))
    onTextChange(rest.trimStart())
  }
  const commit = () => {
    const { value, text, onChange, onTextChange } = latest.current
    if (text.trim()) onChange(addTags(value, text))
    if (text) onTextChange('')
  }
  // Whether a mouse button is held down (on a touch screen, from the tap's mousedown to its mouseup),
  // and the cancel of a commit waiting for that press to end.
  const pressing = useRef(false)
  const pending = useRef<() => void>(undefined)
  useEffect(() => {
    const ac = new AbortController()
    const opts = { capture: true, signal: ac.signal }
    window.addEventListener('mousedown', () => (pressing.current = true), opts)
    for (const type of ['mouseup', 'dragend'])
      window.addEventListener(type, () => (pressing.current = false), opts)
    return () => {
      ac.abort()
      pending.current?.()
    }
  }, [])
  return (
    <>
      {/* A click on the field around the chips goes to the text, as it would in a plain input. Pressing
          the box would take the focus from the text first, and that blur would end the word being
          typed: the press keeps the focus in the text instead, with the caret at its end. Invalid, it
          looks as `ui/input` does with `aria-invalid`, focused too. */}
      <div
        onMouseDown={(e) => {
          const el = input.current
          if (e.target !== e.currentTarget || !el) return
          e.preventDefault()
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
        }}
        data-invalid={invalid || undefined}
        className={cn(
          'flex min-h-8 w-full min-w-0 cursor-text flex-wrap items-center gap-1 rounded-lg border border-input bg-transparent px-2.5 py-0.5 text-base transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 data-invalid:border-destructive data-invalid:ring-3 data-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:data-invalid:border-destructive/50 dark:data-invalid:ring-destructive/40',
          className,
        )}
      >
        {value.map((tag) => {
          const tooLong = tagTooLong(tag)
          return (
            <Tip key={tag} content={tooLong ? t('tagsInput.tooLong', { max: MAX_TAG_LENGTH }) : undefined}>
              <Tag
                tag={tag}
                data-invalid={tooLong || undefined}
                className="max-w-full cursor-default items-center gap-0.5 pr-0.5 break-all data-invalid:ring-1 data-invalid:ring-destructive"
              >
                <Tip content={t('tagsInput.remove')}>
                  <button
                    type="button"
                    // Out of the Tab order, so Tab reaches the text as in any field; Backspace removes
                    // from the keyboard. Pressing it keeps the focus where it is.
                    tabIndex={-1}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onChange(value.filter((t) => t !== tag))}
                    className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm opacity-60 hover:bg-foreground/10 hover:opacity-100"
                    aria-label={t('tagsInput.removeTag', { tag })}
                  >
                    <X className="size-3" />
                  </button>
                </Tip>
              </Tag>
            </Tip>
          )
        })}
        <input
          ref={input}
          id={id}
          aria-label={ariaLabel}
          value={text}
          placeholder={value.length ? undefined : placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? messageId : undefined}
          onChange={(e) => {
            const event = e.nativeEvent as InputEvent
            // Text an input method is still composing stays as it is: changed under it, it would be written twice.
            if (event.isComposing) return onTextChange(e.target.value)
            take(e.target.value, event.inputType === 'insertText' && (event.data ?? '').length <= 1)
          }}
          onCompositionEnd={(e) => take(e.currentTarget.value, true)}
          onKeyDown={(e) => {
            // Safari ends the composition before the keydown of the Enter that confirms it: only its keyCode 229 tells it apart.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter' && text.trim()) {
              // A chip, not the form submitted.
              e.preventDefault()
              commit()
            } else if (e.key === 'Backspace' && !text && value.length) {
              e.preventDefault()
              onChange(value.slice(0, -1))
            }
          }}
          // The window losing the focus (to another window or tab) is not leaving the field: the word
          // waits there for the return. A press that takes the focus commits only once it is released
          // and has clicked: a chip can grow the field and move what is under the pointer, so that the
          // release would miss it. If the focus came back (a press on the field's label), nothing left.
          onBlur={(e) => {
            if (!document.hasFocus()) return
            // Tab on to one of this field's suggestions: that chip takes the typed text, not a tag of its own.
            if (e.relatedTarget && chips.current?.contains(e.relatedTarget as Node)) return
            if (!pressing.current) return commit()
            pending.current?.()
            pending.current = afterPress(() => {
              pending.current = undefined
              if (document.activeElement !== input.current) commit()
            })
          }}
          className="h-6 min-w-16 flex-1 bg-transparent text-ellipsis outline-none placeholder:text-muted-foreground focus-visible:ring-0"
        />
      </div>
      {offered.length > 0 && value.length < MAX_TAGS && (
        // At most two rows of chips, the rest a scroll away, so that many suggestions do not stretch the
        // form. A chip is 1rem of text-xs line, 0.25rem of padding and 2px of border; two of them, the
        // 0.25rem gap and the 0.125rem padding each side make the height. The padding keeps a focused
        // chip's outline clear of the scroll box's edge; the negative margins give its room back (the
        // bottom one only when nothing follows, so a parent's `space-y` gap below is kept).
        <div
          ref={chips}
          role="group"
          aria-label={t('tagsInput.suggested')}
          className="-mx-0.5 -mt-0.5 flex max-h-[calc(2*(1rem+0.25rem+2px)+0.25rem+0.25rem)] min-w-0 flex-wrap gap-1 overflow-y-auto p-0.5 last:-mb-0.5"
        >
          {offered.map((tag) => (
            <button
              key={tag}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                onChange([...value, tag])
                // The typed text is the chip's: an accepted suggestion empties it.
                onTextChange('')
                // The chip goes once added: from the keyboard, the focus it had goes back to the text
                // rather than to the page, so the field is not left. A mouse press never gave it the
                // focus, which stays where it was (in the title being typed, say).
                if (document.activeElement === e.currentTarget) input.current?.focus()
              }}
              aria-label={t('tagsInput.addTag', { tag })}
              className="inline-flex max-w-full items-center gap-0.5 rounded-md border border-dashed px-1.5 py-0.5 text-xs break-all text-muted-foreground hover:border-solid hover:text-foreground"
            >
              <Plus className="size-3 shrink-0" />
              {tag}
            </button>
          ))}
        </div>
      )}
      {invalid && (
        <p id={messageId} className="text-xs text-destructive">
          {[
            over.tooMany && t('tagsInput.tooMany', { max: MAX_TAGS }),
            over.tooLong && t('tagsInput.tooLongTag', { max: MAX_TAG_LENGTH }),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
    </>
  )
}

/**
 * The chips to offer under a project's tags field: its suggestions, then the tags its tickets carry
 * (most used first), each once in the casing already used, none of those in `value`.
 */
export function useTagChoices(projectId: string | number, value: string[]) {
  const { data: project } = useProject(projectId)
  if (!project) return []
  return tagChoices(project.tagSuggestions, project.usedTags, value, project.tagWeek)
}

/**
 * What an empty tags field shows as an example. `program` is the one of a project with code (a severity and a part of
 * the program); one without has neither, and shows the first two tags it offers.
 */
export function useTagExample(projectId: string | number, program: string): string {
  const { data: project } = useProject(projectId)
  if (!project || hasGitSide(project.kinds)) return program
  return (
    tagChoices(project.tagSuggestions, project.usedTags, [], project.tagWeek).slice(0, 2).join(', ') ||
    program
  )
}

/**
 * Runs `fn` once the mouse button held down now is released, after the click that release makes.
 * Returns its cancel.
 */
function afterPress(fn: () => void) {
  const ac = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = () => {
    ac.abort()
    timer = setTimeout(fn)
  }
  for (const type of ['mouseup', 'dragend'])
    window.addEventListener(type, end, { capture: true, signal: ac.signal })
  return () => {
    ac.abort()
    clearTimeout(timer)
  }
}

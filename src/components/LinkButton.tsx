import { type Editor } from '@tiptap/core'
import { Check, Link2, Unlink } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Tip } from '#/components/ui/tooltip'
import { addressOf } from '#/lib/address'
import { composing } from '#/lib/composing'
import { onMac } from '#/lib/machine'

/**
 * The editor's Link button. It asks where the link goes in a small window under the button: the browser's own prompt
 * does not exist in the desktop app. The words selected become the link; with none, the address stands for itself. On
 * a link it shows where that goes, to change or remove it.
 */
export function LinkButton({ editor, on, className }: { editor: Editor; on: boolean; className: string }) {
  const { t } = useTranslation()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [wrong, setWrong] = useState(false)
  // The words the link is for, as they were when the window opened: with the focus in the field they show no selection.
  const [words, setWords] = useState('')
  const [existing, setExisting] = useState(false)

  const onOpenChange = (next: boolean) => {
    if (next) {
      const { from, to } = editor.state.selection
      setTyped((editor.getAttributes('link').href as string | undefined) ?? '')
      setExisting(on)
      setWords(editor.state.doc.textBetween(from, to, ' ').trim())
      setWrong(false)
    }
    setOpen(next)
  }
  // K with the key of the board's search (which leaves it to a text): a link, as in most editors.
  const byKey = useRef(onOpenChange)
  byKey.current = onOpenChange
  useEffect(() => {
    const text = editor.view.dom
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || e.altKey || e.shiftKey || !(onMac() ? e.metaKey : e.ctrlKey)) return
      e.preventDefault()
      byKey.current(true)
    }
    text.addEventListener('keydown', onKey)
    return () => text.removeEventListener('keydown', onKey)
  }, [editor])
  const save = () => {
    const href = addressOf(typed)
    if (!href) return setWrong(true)
    const chain = editor.chain().focus()
    if (existing || !editor.state.selection.empty) chain.extendMarkRange('link').setLink({ href }).run()
    // The space after it ends the link: what is typed next is not part of it.
    else
      chain
        .insertContent([
          { type: 'text', text: typed.trim(), marks: [{ type: 'link', attrs: { href } }] },
          { type: 'text', text: ' ' },
        ])
        .run()
    setOpen(false)
  }
  const remove = () => {
    editor.chain().focus().extendMarkRange('link').unsetLink().run()
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <Tip content={t('editor.link')}>
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={t('editor.link')}
              aria-pressed={on}
              // Keep the selection in the text while clicking the button.
              onMouseDown={(e) => e.preventDefault()}
              className={className}
            />
          }
        >
          <Link2 className="size-3.5" />
        </PopoverTrigger>
      </Tip>
      <PopoverContent
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)]"
        // Back to the text, where the selection still is; a press elsewhere keeps the focus it brings.
        finalFocus={(how) => (how === 'keyboard' ? (editor.view.dom as HTMLElement) : false)}
      >
        <div className="flex min-w-0 items-baseline gap-1.5">
          <Label htmlFor={id}>{t('editor.linkTo')}</Label>
          {words && <span className="truncate text-xs text-muted-foreground">“{words}”</span>}
        </div>
        <div className="flex items-center gap-1.5">
          <Input
            id={id}
            type="url"
            inputMode="url"
            autoComplete="off"
            // As it appears, not a frame later: a letter typed at once would go over the words selected in the text.
            autoFocus
            value={typed}
            placeholder="https://"
            aria-invalid={wrong || undefined}
            aria-describedby={wrong ? `${id}-wrong` : undefined}
            onChange={(e) => {
              setTyped(e.target.value)
              setWrong(false)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || composing(e)) return
              e.preventDefault()
              e.stopPropagation()
              save()
            }}
          />
          <Tip content={t('editor.linkSave')}>
            <Button type="button" size="icon" aria-label={t('editor.linkSave')} onClick={save}>
              <Check />
            </Button>
          </Tip>
          {existing && (
            <Tip content={t('editor.linkRemove')}>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t('editor.linkRemove')}
                onClick={remove}
              >
                <Unlink />
              </Button>
            </Tip>
          )}
        </div>
        {wrong && (
          <p id={`${id}-wrong`} role="alert" className="text-xs text-destructive">
            {t('editor.linkWrong')}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}

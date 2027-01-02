import { Pencil } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { useDiscardChanges } from '#/components/DiscardChanges'
import { TrashIcon } from '#/components/TrashIcon'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'
import { Tip } from '#/components/ui/tooltip'
import { RichEditor, SAVE_BAR, SAVE_BAR_ROOM } from '#/components/RichEditor'
import { stamp } from '#/lib/format'
import { useFocusBack } from '#/lib/inlineForm'
import { cn } from '#/lib/utils'

/** The text of a post or reply, being edited in place: Ctrl/⌘+Enter saves, Esc cancels, asking first when it changed. */
export function EditBox({
  value,
  onSave,
  onCancel,
  pending,
}: {
  value: string
  onSave: (body: string) => void
  onCancel: () => void
  pending: boolean
}) {
  const { t } = useTranslation()
  const [body, setBody] = useState(value)
  useFocusBack()
  const { cancel, question } = useDiscardChanges(body !== value && !pending, onCancel)
  const save = () => body.trim() && !pending && onSave(body)
  return (
    <div className="mt-2 space-y-2">
      <RichEditor
        value={body}
        onChange={setBody}
        onSubmit={save}
        onCancel={cancel}
        autoFocus
        caretRoom={SAVE_BAR_ROOM}
        label={t('postTools.editText')}
      />
      <div className={SAVE_BAR}>
        <Button type="button" variant="ghost" size="sm" onClick={cancel}>
          {t('common.cancel')}
        </Button>
        <Button type="button" size="sm" onClick={save} disabled={!body.trim() || body === value || pending}>
          {pending ? t('postTools.saving') : t('postTools.save')}
        </Button>
      </div>
      {question}
    </div>
  )
}

/** "edited", with when on hover. */
export function Edited({ at }: { at: string | null }) {
  const { t } = useTranslation()
  if (!at) return null
  return (
    <Tip content={t('postTools.editedAt', { when: stamp(at) })}>
      <span className="italic">{t('postTools.edited')}</span>
    </Tip>
  )
}

/**
 * One action in the row under a post or reply: an icon, named for screen readers by `label` (its words
 * as they were when the actions were text), with `tip` as its tooltip.
 */
export function ActionButton({
  label,
  tip,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { label: string; tip: string }) {
  return (
    <Tip content={tip}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={label}
        className={cn('text-muted-foreground [&_svg]:size-3.5', className)}
        {...props}
      />
    </Tip>
  )
}

/**
 * Edit and delete for a post or reply, as icons; they show when its `group` (`group/post`, the post
 * without its thread, or `group/comment`, the reply without its own replies) is hovered, or one of them
 * is focused.
 */
export function PostActions({
  what,
  group,
  onEdit,
  onDelete,
  children,
}: {
  /** What is deleted, for the confirmation. */
  what: 'this post' | 'this reply'
  group: 'post' | 'comment'
  onEdit: () => void
  onDelete: () => void
  /** More actions, before edit. */
  children?: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <span
      className={cn(
        // Out of the way until the pointer is over the text; a finger has no such thing, so they always show.
        'inline-flex items-center gap-0.5 transition-opacity focus-within:opacity-100 pointer-fine:opacity-0',
        group === 'post'
          ? 'pointer-fine:group-hover/post:opacity-100'
          : 'pointer-fine:group-hover/comment:opacity-100',
      )}
    >
      {children}
      <ActionButton label={t('postTools.edit')} tip={t('postTools.edit')} onClick={onEdit}>
        <Pencil />
      </ActionButton>
      <AlertDialog>
        <AlertDialogTrigger
          render={<ActionButton label={t('postTools.delete')} tip={t('postTools.delete')} />}
        >
          <TrashIcon />
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {what === 'this post' ? t('postTools.deletePostTitle') : t('postTools.deleteReplyTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('postTools.deleteText')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onDelete}>
              {t('postTools.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </span>
  )
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Reply } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Actor } from '#/components/Actor'
import { AnnotateImage, useAnnotations } from '#/components/AnnotateImage'
import { Attachments } from '#/components/Attachments'
import { cn } from '#/lib/utils'
import { PendingFiles, UnsentFiles, useFileDrop } from '#/components/PendingFiles'
import { DelayedLoading, SkeletonText } from '#/components/Loading'
import { Markdown } from '#/components/Markdown'
import { ActionButton, EditBox, Edited, PostActions } from '#/components/PostTools'
import { RichEditor } from '#/components/RichEditor'
import { Button } from '#/components/ui/button'
import { del, errorMessage, get, patch, post, uploadAll, type CommentRow } from '#/lib/api'
import { useDraft } from '#/lib/draft'
import { ago } from '#/lib/format'
import { useProjectAgents } from '#/lib/project'

export type Parent = 'ticket' | 'update' | 'review'

/** The comments under one parent, all levels, refreshed every 10 s. */
export function useComments(parentType: Parent, parentId: number) {
  const key = ['comments', parentType, parentId]
  const { data, isPending } = useQuery({
    queryKey: key,
    queryFn: () => get<CommentRow[]>(`/api/comments?parentType=${parentType}&parentId=${parentId}`),
    refetchInterval: 10_000,
  })
  // `loading` until the first answer for this parent: the thread is not empty yet, it is unknown.
  return { key, comments: data ?? [], loading: isPending }
}

/**
 * A comment with its replies (from `comments`, the whole thread), its actions in a row under its own
 * text, before its replies. `onReply` puts a reply button there; `hideTime` leaves its own time out, for
 * when a timeline shows it already; `label` names its kind next to the author. Edit and delete refresh
 * the thread under `threadKey`.
 */
export function CommentItem({
  c,
  comments,
  threadKey,
  onReply,
  hideTime = false,
  label,
  depth = 0,
}: {
  c: CommentRow
  comments: CommentRow[]
  threadKey: unknown[]
  onReply?: () => void
  hideTime?: boolean
  label?: string
  depth?: number
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const refresh = () => {
    // Reply counts on the ticket page.
    qc.invalidateQueries({ queryKey: ['ticket'] })
    qc.invalidateQueries({ queryKey: ['daily'] })
    return qc.invalidateQueries({ queryKey: threadKey })
  }
  const onError = (err: unknown) => toast.error(errorMessage(err))
  const edit = useMutation({
    mutationFn: (body: string) => patch(`/api/comments/${c.id}`, { body }),
    // Back to reading once the changed text is the one shown.
    onSuccess: async () => {
      await refresh()
      setEditing(false)
    },
    onError,
  })
  const remove = useMutation({ mutationFn: () => del(`/api/comments/${c.id}`), onSuccess: refresh, onError })
  // Deleted: gone at once, and back if the board refuses.
  if (remove.isPending) return null
  return (
    <div className={depth ? 'ml-6 border-l pl-3' : ''}>
      {/* The comment without its replies: hovering it shows its own edit and delete, not theirs. A link
            lands on it as #reply-<id> (src/lib/reveal.ts), below the ticket page's stuck header. */}
      <div
        id={`reply-${c.id}`}
        className="group/comment scroll-mt-[calc(var(--ticket-header,4rem)+1rem)] rounded-md"
      >
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Actor name={c.author} via={c.via} className="text-foreground" />
          {label && <span>{label}</span>}
          {!hideTime && <span>{ago(c.createdAt)}</span>}
          <Edited at={c.editedAt} />
        </div>
        {editing ? (
          <EditBox
            value={c.body}
            pending={edit.isPending}
            onSave={(body) => edit.mutate(body)}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Markdown className="mt-1">{c.body}</Markdown>
        )}
        <Attachments items={c.attachments} />
        <div role="group" aria-label={t('thread.replyActions')} className="mt-1 flex items-center gap-0.5">
          {depth === 0 && onReply && (
            <ActionButton label={t('thread.reply')} tip={t('thread.reply')} onClick={onReply}>
              <Reply />
            </ActionButton>
          )}
          <PostActions
            what="this reply"
            group="comment"
            onEdit={() => setEditing(true)}
            onDelete={() => remove.mutate()}
          />
        </div>
      </div>
      {comments
        .filter((r) => r.replyTo === c.id)
        .map((r) => (
          <div key={r.id} className="mt-3">
            <CommentItem c={r} comments={comments} threadKey={threadKey} depth={depth + 1} />
          </div>
        ))}
    </div>
  )
}

/** A comment thread under anything: tickets, updates, PRs, review results. Replies nest one level. */
export function Thread({
  parentType,
  parentId,
  compact = false,
  writing = false,
  onSent,
}: {
  parentType: Parent
  parentId: number
  compact?: boolean
  /** Opened to write a reply: the caret is in the box. */
  writing?: boolean
  /** Once a reply written here is in the thread. */
  onSent?: () => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { key, comments, loading } = useComments(parentType, parentId)
  const [replyTo, setReplyTo] = useState<number | null>(null)
  const [body, setBody, bodySent] = useDraft(`reply.${parentType}.${parentId}`)
  const [files, setFiles] = useState<File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  // Reply on one of them goes to the box, which can be a screen further down.
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (replyTo !== null) form.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()
  }, [replyTo])
  // A picture opens the canvas before it joins the reply's files; the rest go straight in.
  const annotate = useAnnotations((added) => setFiles((prev) => [...prev, ...added]))
  const drop = useFileDrop(annotate.add)
  const agents = useProjectAgents()
  const ask = agents.length ? t('thread.ask', { name: agents[0]!.name }) : ''

  const send = useMutation({
    mutationFn: async (sent: { body: string; files: File[] }) => {
      const attachmentIds = await uploadAll(sent.files)
      return post('/api/comments', { parentType, parentId, replyTo, body: sent.body, attachmentIds })
    },
    // What was sent stays in the box until it is in the thread; what was typed or added after it stays there.
    onSuccess: async (_data, sent) => {
      qc.invalidateQueries({ queryKey: ['daily'] })
      await qc.invalidateQueries({ queryKey: key })
      bodySent(sent.body)
      setFiles((now) => now.filter((file) => !sent.files.includes(file)))
      setReplyTo(null)
      onSent?.()
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  const submit = () => body.trim() && !send.isPending && send.mutate({ body, files })

  const roots = comments.filter((c) => !c.replyTo)
  return (
    <div className="space-y-4">
      {loading && (
        <DelayedLoading label={t('loading.replies')}>
          <SkeletonText lines={2} />
        </DelayedLoading>
      )}
      {!loading && roots.length === 0 && !compact && (
        <p className="text-sm text-muted-foreground">{t('thread.empty')}</p>
      )}
      {roots.map((c) => (
        <CommentItem key={c.id} c={c} comments={comments} threadKey={key} onReply={() => setReplyTo(c.id)} />
      ))}
      <form
        ref={form}
        {...drop.props}
        className={cn('space-y-2 rounded-md', drop.className)}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {replyTo && (
          <div className="text-xs text-muted-foreground">
            {t('thread.replyingTo', { name: comments.find((c) => c.id === replyTo)?.author })} ·{' '}
            <button type="button" className="underline" onClick={() => setReplyTo(null)}>
              {t('common.cancel')}
            </button>
          </div>
        )}
        <RichEditor
          value={body}
          onChange={setBody}
          onFiles={annotate.add}
          onAttach={() => fileInput.current?.click()}
          onSubmit={submit}
          autoFocus={writing}
          minHeight={compact ? 'min-h-12' : 'min-h-20'}
          label={t('thread.reply')}
          placeholder={compact ? t('thread.placeholderCompact', { ask }) : t('thread.placeholder', { ask })}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              if (picked.length) annotate.add(picked)
              // Clear it, so picking a file that was just removed registers again.
              e.target.value = ''
            }}
          />
          <PendingFiles files={files} onChange={setFiles} />
          <UnsentFiles files={send.isPending ? [] : files} drop={() => setFiles([])} />
          <Button type="submit" size="sm" className="ml-auto" disabled={!body.trim() || send.isPending}>
            {send.isPending ? t('thread.sending') : t('thread.reply')}
          </Button>
        </div>
      </form>
      <AnnotateImage
        file={annotate.current}
        onAttach={annotate.attach}
        onAttachOriginal={annotate.attachOriginal}
        onCancel={annotate.cancel}
        finalFocus={annotate.finalFocus}
      />
    </div>
  )
}

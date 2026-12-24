import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { NoAnswerError, get, type Me } from '#/lib/api'
import { ASK_AGAIN_MS } from '#/lib/connection'
import { clockOn } from '#/lib/format'

/**
 * While the board does not answer (it is starting again, the laptop woke up before its network did, a phone is
 * between two networks), one notice says so and since when the page is old: the pages keep what they show. When
 * it answers again the notice goes and the page is brought up to date.
 *
 * A read that got no answer twice, or a change that got none, raises the question, and `/api/me` settles it: one
 * request that fails while the board answers the others is that request's trouble, not the connection's.
 */
export function ConnectionNotice() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const [lost, setLost] = useState(false)
  // When the board last answered: how old the page is.
  const answered = useRef(new Date().toISOString())

  useEffect(() => {
    const stopReads = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return
      const { action } = event
      if (action.type === 'success' && !action.manual) answered.current = new Date().toISOString()
      else if (action.type === 'failed' && action.failureCount > 1 && action.error instanceof NoAnswerError)
        setAsking(true)
    })
    const stopChanges = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.mutation.state.error instanceof NoAnswerError) setAsking(true)
    })
    return () => {
      stopReads()
      stopChanges()
    }
  }, [queryClient])

  useEffect(() => {
    if (!asking) return
    let left = false
    let next: number | undefined
    const ask = async () => {
      const answers = await get<Me>('/api/me').then(
        () => true,
        // A refusal is an answer.
        (error: unknown) => !(error instanceof NoAnswerError),
      )
      if (left) return
      setLost(!answers)
      if (answers) setAsking(false)
      else next = window.setTimeout(ask, ASK_AGAIN_MS)
    }
    void ask()
    return () => {
      left = true
      window.clearTimeout(next)
    }
  }, [asking])

  useEffect(() => {
    if (!lost) return
    const notice = toast.loading(t('connection.lost'), {
      description: t('connection.old', { time: clockOn(answered.current) }),
      duration: Infinity,
    })
    return () => {
      toast.dismiss(notice)
      void queryClient.invalidateQueries()
    }
  }, [lost, t, queryClient])
  return null
}

import { type QueryKey, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { errorMessage } from '#/lib/api'

/**
 * Moves a row of a list the server keeps in order: the row is in its new place at once, and back where it was with the
 * reason when the server refuses. Moves are sent one after another, and the list is read again after the last.
 */
export function useReorder<T extends { id: number }>(
  key: QueryKey,
  save: (ids: number[]) => Promise<unknown>,
  onSaved?: () => void,
) {
  const qc = useQueryClient()
  const mutationKey = ['reorder', ...key]
  const { mutate } = useMutation({
    mutationKey,
    scope: { id: mutationKey.join() },
    mutationFn: save,
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => {
      if (qc.isMutating({ mutationKey }) > 1) return
      void qc.invalidateQueries({ queryKey: key })
      onSaved?.()
    },
  })
  return (from: number, by: -1 | 1) => {
    const rows = [...(qc.getQueryData<T[]>(key) ?? [])]
    const [row] = rows.splice(from, 1)
    if (!row) return
    rows.splice(from + by, 0, row)
    void qc.cancelQueries({ queryKey: key })
    qc.setQueryData(key, rows)
    mutate(rows.map((r) => r.id))
  }
}

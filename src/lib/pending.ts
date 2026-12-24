import { type QueryKey, useMutationState } from '@tanstack/react-query'

/**
 * What the page has sent under `key` and not seen the result of yet, oldest first, to draw as if the board had it
 * already: nobody waits for an answer to see what they just did. A mutation of that key stays here until the board
 * has answered and the page has read the result (its `onSuccess` returns the read, `invalidateQueries`), so the old
 * value never comes back in between; one that is refused leaves, and the old value shows again.
 */
export function usePending<V>(key: QueryKey): V[] {
  return useMutationState({
    filters: { mutationKey: key, status: 'pending' },
    select: (mutation) => mutation.state.variables as V,
  })
}

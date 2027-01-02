import { useRef, useState } from 'react'

/**
 * A setting as the person left it: what they pick shows at once, while `send` tells the board, and the saved
 * `value` again after the last answer. A refusal (the promise fails, or the value stays as it was) puts it back.
 */
export function useSent<V>(value: V, send: (next: V) => Promise<unknown>): [V, (next: V) => void] {
  const [sent, setSent] = useState<{ value: V } | null>(null)
  const last = useRef(0)
  const change = (next: V) => {
    const mine = ++last.current
    setSent({ value: next })
    const answered = () => {
      if (last.current === mine) setSent(null)
    }
    void send(next).then(answered, answered)
  }
  return [sent ? sent.value : value, change]
}

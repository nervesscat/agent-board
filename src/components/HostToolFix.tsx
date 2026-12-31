import type { ReactNode } from 'react'

/** The commands and addresses the fixes of `hostToolText`, and the next step of the tailnet entrance, name: the same letters in every language. */
const PARTS =
  /(https?:\/\/[^\s),;]+|gh auth login|corepack enable pnpm|sudo apt install --only-upgrade gh|brew upgrade gh|tailscale up)/

/**
 * How to get a missing tool back, with what is typed shown as code, as commands are everywhere, and an address as a
 * link that opens beside the board. The text comes from `hostToolText`, or through `Trans` around its `{{fix}}`.
 */
export function HostToolFix({ children }: { children?: ReactNode }) {
  const text = Array.isArray(children) ? children.join('') : String(children ?? '')
  return text.split(PARTS).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : part.startsWith('http') ? (
      <a key={i} href={part} target="_blank" rel="noreferrer" className="underline underline-offset-2">
        {part}
      </a>
    ) : (
      <code key={i}>{part}</code>
    ),
  )
}

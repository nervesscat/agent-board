import type { ReactNode } from 'react'

import { TOOL_COMMANDS } from '#/lib/toolCommands'

/**
 * How to get a missing tool back, with what is typed shown as code, as commands are everywhere, and an address as a
 * link that opens beside the board. The text comes from `hostToolText`, or through `Trans` around its `{{fix}}`.
 */
export function HostToolFix({ children }: { children?: ReactNode }) {
  const text = Array.isArray(children) ? children.join('') : String(children ?? '')
  return text.split(TOOL_COMMANDS).map((part, i) =>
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

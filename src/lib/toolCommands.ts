import { escapeMarkdown } from './markdownPlain'

/**
 * The commands and addresses that the fixes of a missing tool (`hostToolText`, the server's hostTools.ts) and the next
 * step of the tailnet entrance name: the same letters in every language. A text split by it has them at the odd places.
 */
export const TOOL_COMMANDS =
  /(https?:\/\/[^\s),;]+|gh auth login|corepack enable pnpm|sudo apt install --only-upgrade gh|brew upgrade gh|tailscale up)/

/** The fix of a missing tool as a line of a notification: what is typed is code, as it is over the pages. */
export const fixLine = (fix: string) =>
  `To fix: ${fix
    .split(TOOL_COMMANDS)
    .map((part, i) => (i % 2 === 0 ? escapeMarkdown(part) : part.startsWith('http') ? part : `\`${part}\``))
    .join('')}.`

/**
 * The address a person means by what they typed for a link. `example.org/page` is a web page, not a page of the board
 * beside this one; `ana@example.org` is a mail; a path from the root is a page of the board. Null when it is none of
 * these, or of a kind the board's texts do not open (`file:`, `javascript:`).
 */
export function addressOf(typed: string): string | null {
  const text = typed.trim()
  if (/^(https?:\/\/|mailto:)[^\s/]/i.test(text)) return text.replace(/\s/g, '%20')
  if (!text || /\s/.test(text)) return null
  if (/^[/#](?!\/)/.test(text)) return text
  if (/^[^@/:]+@[^@/:]+\.[^@/:]+$/.test(text)) return `mailto:${text}`
  // This machine and a bare number are asked for without https: that is how they answer.
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(text)) return `http://${text}`
  if (/^[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)+(:\d+)?([/?#].*)?$/u.test(text)) return `https://${text}`
  return null
}

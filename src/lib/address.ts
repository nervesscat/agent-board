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

/**
 * Whether an address becomes a link by itself as it is typed: a whole one, `www.`, a mail, and a bare name only where
 * it can be nothing else. `README.md`, `build.sh`, `index.rs` and `Array.map` end like names of the web do too, and a
 * link on them leads to a stranger's page.
 */
export const linksItself = (typed: string) =>
  /^([a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)/i.test(typed) ||
  /^[^\s@/]+@[^\s@/]+$/.test(typed) ||
  /^[^\s@/]+\.(com|org)([/?#:]|$)/i.test(typed)

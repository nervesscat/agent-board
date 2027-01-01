/**
 * A place in a text that is read, to find again in the editor that takes its turn: the editor draws the same words with
 * other elements around them, so the place goes by the words, not by their position on the page.
 */
export interface TextPlace {
  /** The letters of the text before the place, spaces left out: how words wrap or are set apart differs. */
  before: number
  /** The letters that follow it, which settle the place where the two texts differ by a mark. */
  next: string
  /** Where it stands on the screen. */
  y: number
}

const LETTERS = 24
const bare = (text: string) => text.replace(/\s+/g, '')

interface Caret {
  node: globalThis.Node
  offset: number
}

/** The letter under a point of the screen, if there is one. */
function caretAt(x: number, y: number): Caret | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: globalThis.Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  const at = doc.caretPositionFromPoint?.(x, y)
  if (at) return { node: at.offsetNode, offset: at.offset }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

/** The place in `text` under a point of the screen (where it was clicked), or null when no letter is there. */
export function placeAt(text: HTMLElement, x: number, y: number): TextPlace | null {
  const caret = caretAt(x, y)
  if (!caret || !text.contains(caret.node)) return null
  const before = document.createRange()
  before.setStart(text, 0)
  before.setEnd(caret.node, caret.offset)
  const after = document.createRange()
  after.setStart(caret.node, caret.offset)
  after.setEnd(text, text.childNodes.length)
  return { before: bare(before.toString()).length, next: bare(after.toString()).slice(0, LETTERS), y }
}

/** How many letters of `text` (without its spaces) come before the place: where its next letters stand nearest to it. */
export function lettersBefore(text: string, { before, next }: Pick<TextPlace, 'before' | 'next'>): number {
  if (!next) return Math.min(before, text.length)
  let best = -1
  for (let at = text.indexOf(next); at >= 0; at = text.indexOf(next, at + 1))
    if (best < 0 || Math.abs(at - before) < Math.abs(best - before)) best = at
  return best < 0 ? Math.min(before, text.length) : best
}

/** The place found again in `root`, which holds the same words: a text node and an offset in it. */
export function findPlace(root: HTMLElement, place: TextPlace): Caret | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  let left = lettersBefore(bare(nodes.map((node) => node.data).join('')), place)
  for (const [i, node] of nodes.entries()) {
    const letters = bare(node.data).length
    // At the end of a node the place is before the next one's first letter, unless there is none.
    if (left > letters || (left === letters && i < nodes.length - 1)) {
      left -= letters
      continue
    }
    for (let offset = 0; offset < node.data.length; offset++) {
      if (/\s/.test(node.data[offset])) continue
      if (left === 0) return { node, offset }
      left--
    }
    return { node, offset: node.data.length }
  }
  return null
}

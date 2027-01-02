import { useRouter } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { type ComponentPropsWithoutRef, memo, type ReactNode, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { useTranslation } from 'react-i18next'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

import { AgentAvatar } from '#/components/AgentAvatar'
import { CodeBlock } from '#/components/CodeBlock'
import { FoldSummary } from '#/components/FoldSummary'
import { galleryItem } from '#/components/Gallery'
import { Tip } from '#/components/ui/tooltip'
import { asShown } from '#/lib/markdownPlain'
import { boardPage, dropDownload, onceGone, pictureUrl } from '#/lib/pictures'
import { type AgentFace, useProjectAgents } from '#/lib/project'
import { useEntryChoice } from '#/lib/remembered'
import { withoutTerminalCodes } from '#/lib/terminalCodes'

const MENTION = '#agent:'

const parser = unified().use(remarkParse).use(remarkGfm)

interface Node {
  type: string
  children?: Node[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** The node types that are code, a link, a picture or a link's definition: their text is left as written. */
const SKIPPED = new Set([
  'code',
  'inlineCode',
  'link',
  'linkReference',
  'definition',
  'image',
  'imageReference',
  'html',
])

/**
 * The places in the markdown that are code or a link (their text, their address, their label), by offset: as
 * the parser reads them, so a fence of any length or tilde, an indented block, a code span, an autolinked
 * address, a reference link with its definition, a picture and a link's label are all found, not guessed at.
 */
function codeAndLinkSpans(md: string): [number, number][] {
  const spans: [number, number][] = []
  const walk = (node: Node) => {
    if (SKIPPED.has(node.type)) {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) spans.push([start, end])
      return
    }
    node.children?.forEach(walk)
  }
  walk(parser.parse(md) as Node)
  return spans
}

/**
 * `@name` of one of the project's agents becomes a link the renderer turns into a chip. Code (fenced or
 * inline) and links are left alone, and so is anything that is not one of the project's agents.
 */
function linkMentions(md: string, agents: AgentFace[]): string {
  if (!agents.length) return md
  const byName = new Map(agents.map((a) => [a.name.toLowerCase(), a.name]))
  const skip = codeAndLinkSpans(md)
  return md.replace(/(?<![\w@[])@([A-Za-z0-9][A-Za-z0-9_-]*)/g, (whole, name: string, offset: number) => {
    if (skip.some(([start, end]) => offset >= start && offset < end)) return whole
    const agent = byName.get(name.toLowerCase())
    return agent ? `[@${agent}](${MENTION}${agent})` : whole
  })
}

/** HTML is shown as written, but for the line break of a table cell and a fold (`<details>`). */
const remarkAsShown = () => (tree: Parameters<typeof asShown>[0]) => void asShown(tree)

const remarkPlugins = [remarkGfm, remarkAsShown]

type Handlers = NonNullable<
  NonNullable<ComponentPropsWithoutRef<typeof ReactMarkdown>['remarkRehypeOptions']>['handlers']
>
type Handler = NonNullable<Handlers['text']>

/** A fold and its title as the elements `componentsFor` draws: no other elements of these names come from a text. */
const fold: Handler = (state, node: { open?: boolean; place: number }) => ({
  type: 'element',
  tagName: 'details',
  properties: { open: node.open, id: `${node.place}` },
  children: state.wrap(state.all(node as never), true),
})
const foldTitle: Handler = (state, node) => ({
  type: 'element',
  tagName: 'summary',
  properties: {},
  children: state.all(node),
})
const handlers = { fold, foldTitle } as Handlers

const OPEN_CLOSED = ['closed', 'open'] as const

/** A fold of a text, left open when the reader comes back to the page. */
function Fold({ name, open, children }: { name: string; open?: boolean; children: ReactNode }) {
  const [shown, show] = useEntryChoice(`md.${name}`, open ? 'open' : 'closed', OPEN_CLOSED)
  return (
    <details
      open={shown === 'open'}
      onToggle={(e) => show(e.currentTarget.open ? 'open' : 'closed')}
      className="my-3"
    >
      {children}
    </details>
  )
}

type MarkdownProps = {
  children: string
  className?: string
  inline?: boolean
  links?: 'anchors' | 'text'
}

/**
 * A link to a place on the board (another page, a `#post` of this one): it opens in this tab, as a step the router's
 * Back and Forward follow. `to`: its address; a #link's is the page it is on.
 */
function BoardAnchor({ to, ...props }: ComponentPropsWithoutRef<'a'> & { to: string }) {
  const router = useRouter()
  return (
    <a
      {...props}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        const { pathname, search } = window.location
        router.history.push(to.startsWith('#') ? `${pathname}${search}${to}` : to)
      }}
    />
  )
}

/**
 * Markdown as agents write it; images and links are the board's own uploads or external URLs.
 *
 * `inline` draws it as one compact flow that fits a row, a tooltip, a toast or a label: paragraphs join
 * on one line, headings and lists stay compact, and nothing uses the prose scale. `links="text"` keeps
 * a link's words as plain text, for markdown inside something that is itself a link or a button (a row,
 * an option), so the words stay in the accessible name and no link sits inside a link.
 *
 * Reading the text is the dearest thing a page of posts does, so a text is read once: drawn again with the
 * same words it is left as it is, its links and pictures with it.
 */
export const Markdown = memo(function Markdown(props: MarkdownProps) {
  // Mentions need the project's agents: only a text that can name one reads them, so plain previews stay cheap.
  return /@[A-Za-z0-9]/.test(props.children) ? (
    <MarkdownWithAgents {...props} />
  ) : (
    <MarkdownContent {...props} agents={NO_AGENTS} />
  )
})

const NO_AGENTS: AgentFace[] = []

function MarkdownWithAgents(props: MarkdownProps) {
  const agents = useProjectAgents()
  return <MarkdownContent {...props} agents={agents} />
}

type HastNode = { type: string; tagName?: string; value?: string; children?: HastNode[] }

/**
 * The least room a cell of a table takes, by what it holds, so that the table fits its box where its words can wrap
 * and only then scrolls sideways: a word or two stay on one line, a sentence gets half its length (up to 32
 * characters), and a picture is not squeezed to nothing.
 */
function cellRoom(cell: HastNode | undefined): { minWidth?: string; whiteSpace?: 'nowrap' } {
  let length = 0
  let picture = false
  const read = (n: HastNode) => {
    if (n.type === 'text') length += (n.value ?? '').length
    if (n.tagName === 'img') picture = true
    n.children?.forEach(read)
  }
  if (cell) read(cell)
  if (picture) return { minWidth: '24ch' }
  return length <= 12 ? { whiteSpace: 'nowrap' } : { minWidth: `${Math.min(32, Math.max(12, length / 2))}ch` }
}

/** A short, stable key for a text: the same text gives the same key on every mount and reload (FNV-1a, base 36). */
function contentKey(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

/** Off the page, a picture still on its way stops coming (dropDownload). */
const dropWhenGone = (img: HTMLImageElement | null) =>
  img ? () => onceGone(img, () => dropDownload(img)) : undefined

/** How each part of a text is drawn: `inline` as one compact flow, else as prose. */
function componentsFor(
  t: TFunction,
  inline: boolean,
  links: 'anchors' | 'text',
  agents: AgentFace[],
  name: string,
): Components {
  const anchor: Components['a'] = ({ node: _n, children: label, ...props }) => {
    const agent =
      props.href?.startsWith(MENTION) && agents.find((a) => a.name === props.href!.slice(MENTION.length))
    if (agent)
      return (
        <Tip content={t('markdown.agentChip', { name: agent.name })}>
          <span className="inline-flex items-center gap-1 rounded bg-muted px-1 align-baseline font-medium not-prose">
            <AgentAvatar agent={agent} className="size-3.5" />@{agent.name}
          </span>
        </Tip>
      )
    if (links === 'text') return <span>{label}</span>
    // A #link is to something on the same page (a post, a reply), another may be to a page of the board (a ticket):
    // it opens in this tab, as a step of the router's history, so Back returns to where the reader was.
    const hash = props.href?.startsWith('#') && !props.href.startsWith(MENTION) ? props.href : undefined
    const page = hash ?? (props.href && boardPage(props.href))
    const linkClass = inline
      ? `underline underline-offset-2 decoration-primary/60 hover:decoration-primary ${props.className ?? ''}`
      : props.className
    if (page)
      return (
        <BoardAnchor {...props} href={page} className={linkClass} to={page}>
          {label}
        </BoardAnchor>
      )
    return (
      <a {...props} className={linkClass} target="_blank" rel="noreferrer">
        {label}
      </a>
    )
  }

  const image: Components['img'] = ({ node: _n, ...props }) => (
    <img
      {...props}
      {...(typeof props.src === 'string' &&
        galleryItem({ src: props.src, name: props.alt || props.src, mime: 'image/*' }))}
      src={typeof props.src === 'string' ? pictureUrl(props.src, 'screen') : props.src}
      ref={dropWhenGone}
      className={
        inline
          ? 'my-0.5 inline-block max-h-24 max-w-full cursor-zoom-in rounded border align-middle'
          : 'cursor-zoom-in rounded-md border'
      }
      loading="lazy"
    />
  )

  const Heading: Components['h1'] = ({ node: _n, children: label, ...props }) => (
    <span {...props} className="inline font-semibold">
      {label}
    </span>
  )
  const Paragraph: Components['p'] = ({ node: _n, children: label, ...props }) => (
    <span {...props} className="inline">
      {label}
    </span>
  )
  const ListItem: Components['li'] = ({ node: _n, children: label, ...props }) => (
    <span {...props} className="inline">
      {label}
    </span>
  )
  const List: Components['ul'] = ({ node: _n, ...props }) => <span {...props} className="inline" />
  const Blockquote: Components['blockquote'] = ({ node: _n, ...props }) => (
    <span {...props} className="inline" />
  )

  const table = (Tag: 'span' | 'div', tableClass?: string): Components['table'] =>
    function Table({ node: _n, ...props }) {
      return (
        <Tag
          data-md-table-scroll
          className={
            Tag === 'span'
              ? 'inline-block max-w-full overflow-x-auto align-top'
              : 'edge-fade my-6 max-w-full overflow-x-auto'
          }
        >
          <table {...props} className={tableClass} />
        </Tag>
      )
    }

  if (!inline)
    return {
      a: anchor,
      img: image,
      table: table('div'),
      th: ({ node, ...props }) => <th {...props} style={{ ...props.style, ...cellRoom(node) }} />,
      td: ({ node, ...props }) => <td {...props} style={{ ...props.style, ...cellRoom(node) }} />,
      pre: ({ node: _n, ...props }) => <CodeBlock {...props} />,
      details: ({ id, open, children: held }) => (
        <Fold name={`${name}-${id}`} open={open}>
          {held}
        </Fold>
      ),
      summary: ({ children: label }) => (
        <FoldSummary className="font-medium text-foreground">
          <span className="min-w-0">{label}</span>
        </FoldSummary>
      ),
    }
  return {
    a: anchor,
    img: image,
    p: Paragraph,
    h1: Heading,
    h2: Heading,
    h3: Heading,
    h4: Heading,
    h5: Heading,
    h6: Heading,
    ul: List,
    ol: List,
    li: ListItem,
    blockquote: Blockquote,
    details: ({ children: held }) => <span>{held}</span>,
    summary: ({ children: label }) => <span className="font-semibold">{label}</span>,
    code: ({ node: _n, ...props }) => (
      <code {...props} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.9em] break-words" />
    ),
    pre: ({ node: _n, children: label, ...props }) => (
      <span
        {...props}
        className="inline-block max-w-full overflow-x-auto rounded bg-muted px-1 py-0.5 align-baseline font-mono text-[0.9em] whitespace-pre-wrap [&>code]:bg-transparent [&>code]:p-0"
      >
        {label}
      </span>
    ),
    table: table('span', 'border-collapse text-[0.95em]'),
    th: ({ node: _n, ...props }) => (
      <th {...props} className="border border-border px-1 py-0 text-left font-medium" />
    ),
    td: ({ node: _n, ...props }) => <td {...props} className="border border-border px-1 py-0 text-left" />,
    hr: ({ node: _n, ...props }) => (
      <span {...props} className="mx-1 inline-block h-px w-4 bg-border align-middle" />
    ),
  }
}

function MarkdownContent({
  children,
  className = '',
  inline = false,
  links = 'anchors',
  agents,
}: MarkdownProps & { agents: AgentFace[] }) {
  const { t } = useTranslation()
  // Each block numbers its footnotes from 1: its own prefix keeps a footnote's id unique on the page, so a
  // link to a note lands on the note of its own block. The prefix comes from the block's text, not from its
  // place in the tree: an address to a note (kept in the history, bookmarked, reloaded) names the same id
  // whenever the block is drawn. Two blocks with the same text share their ids, as they show the same notes.
  const footnotes = useMemo(
    () => contentKey(`${inline ? 'inline' : 'block'}\n${children}`),
    [inline, children],
  )
  // The same components as long as what they read is: new ones would make React take every link and picture
  // down and put it up again.
  const components = useMemo(
    () => componentsFor(t, inline, links, agents, footnotes),
    [t, inline, links, agents, footnotes],
  )
  const text = useMemo(() => linkMentions(withoutTerminalCodes(children), agents), [children, agents])

  const Wrapper = inline ? 'span' : 'div'
  return (
    <Wrapper
      data-md-inline={inline ? '' : undefined}
      className={
        inline
          ? `inline max-w-none wrap-anywhere ${className}`
          : `prose prose-sm dark:prose-invert max-w-none break-words ${className}`
      }
    >
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        remarkRehypeOptions={{ clobberPrefix: `md${footnotes}-`, handlers }}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </Wrapper>
  )
}

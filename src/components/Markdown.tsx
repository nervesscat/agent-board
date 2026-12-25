import { useRouter } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { type ComponentPropsWithoutRef, useMemo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import { useTranslation } from 'react-i18next'
import remarkGfm from 'remark-gfm'

import { AgentAvatar } from '#/components/AgentAvatar'
import { CodeBlock } from '#/components/CodeBlock'
import { galleryItem } from '#/components/Gallery'
import { Tip } from '#/components/ui/tooltip'
import type { ProjectAgent } from '#/lib/api'
import { useProjectAgents } from '#/lib/project'

const MENTION = '#agent:'
const PLUGINS = [remarkGfm]
const NO_AGENTS: ProjectAgent[] = []

/**
 * `@name` of one of the project's agents becomes a link the renderer turns into a chip. Code (fenced or
 * inline) is left alone, and so is anything that is not one of the project's agents.
 */
function linkMentions(md: string, agents: ProjectAgent[]): string {
  if (!agents.length) return md
  const byName = new Map(agents.map((a) => [a.name.toLowerCase(), a.name]))
  return md
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/(?<![\w@[])@([A-Za-z0-9][A-Za-z0-9_-]*)/g, (whole, name: string) => {
            const agent = byName.get(name.toLowerCase())
            return agent ? `[@${agent}](${MENTION}${agent})` : whole
          }),
    )
    .join('')
}

type MarkdownProps = {
  children: string
  className?: string
  inline?: boolean
  links?: 'anchors' | 'text'
}

/** A #link to the same page: it lands there, in this tab, as a step the router's Back and Forward follow. */
function HashAnchor({ hash, ...props }: ComponentPropsWithoutRef<'a'> & { hash: string }) {
  const router = useRouter()
  return (
    <a
      {...props}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        const { pathname, search } = window.location
        router.history.push(`${pathname}${search}${hash}`)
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
 */
export function Markdown(props: MarkdownProps) {
  // Mentions need the project's agents: only a text that can name one reads them, so plain previews stay cheap.
  return /@[A-Za-z0-9]/.test(props.children) ? (
    <MarkdownWithAgents {...props} />
  ) : (
    <MarkdownContent {...props} agents={NO_AGENTS} />
  )
}

function MarkdownWithAgents(props: MarkdownProps) {
  const agents = useProjectAgents()
  return <MarkdownContent {...props} agents={agents} />
}

type Drawn = { inline: boolean; links: 'anchors' | 'text'; agents: ProjectAgent[]; t: TFunction }

/** What each element of a text is drawn with. */
function componentsOf({ inline, links, agents, t }: Drawn): Components {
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
    // A #link is to something on the same page (a post, a reply): it lands there, in this tab,
    // as a step of the router's history, so Back and Forward return to where the reader was.
    const hash = props.href?.startsWith('#') && !props.href.startsWith(MENTION) ? props.href : null
    const linkClass = inline
      ? `underline underline-offset-2 decoration-primary/60 hover:decoration-primary ${props.className ?? ''}`
      : props.className
    if (hash)
      return (
        <HashAnchor {...props} className={linkClass} hash={hash}>
          {label}
        </HashAnchor>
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
              : 'max-w-full overflow-x-auto'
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
      pre: ({ node: _n, ...props }) => <CodeBlock {...props} />,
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
}: MarkdownProps & { agents: ProjectAgent[] }) {
  const { t } = useTranslation()
  // The same set for as long as what it draws with is the same. Made anew at each render it would be other
  // elements to React, and the text would be built again whenever the page refreshes (the timeline does every
  // second): what the reader selected, and the focus on a link in it, would go.
  const components = useMemo(() => componentsOf({ inline, links, agents, t }), [inline, links, agents, t])
  const text = useMemo(
    () => (
      <ReactMarkdown remarkPlugins={PLUGINS} components={components}>
        {linkMentions(children, agents)}
      </ReactMarkdown>
    ),
    [children, agents, components],
  )
  const Wrapper = inline ? 'span' : 'div'
  return (
    <Wrapper
      data-md-inline={inline ? '' : undefined}
      className={
        inline
          ? `inline max-w-none break-words [overflow-wrap:anywhere] ${className}`
          : `prose prose-sm dark:prose-invert max-w-none break-words ${className}`
      }
    >
      {text}
    </Wrapper>
  )
}

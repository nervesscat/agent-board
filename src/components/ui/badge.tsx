import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'
import type { ComponentProps } from 'react'

const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground [a]:hover:bg-primary/80',
        secondary: 'bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80',
        destructive:
          'bg-destructive/10 text-[color-mix(in_oklab,var(--destructive)_82%,black)] dark:text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20',
        outline: 'border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground',
        ghost: 'hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50',
        link: 'text-primary underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: 'badge',
      variant,
    },
  })
}

/**
 * A count beside a label, inside a tab, chip, toggle, option or menu item. The box is an outline in the
 * control's own ink, with no fill: a control can be drawn with its ink as the plate (a selected tab in
 * reverse video, a highlighted option), so a filled box of a page colour can be the colour of the number.
 * The number takes that ink, so it reads as well as the label beside it, in every look and in both schemes.
 */
function CountBadge({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="count-badge"
      className={cn('rounded-full border border-current/40 px-1.5 text-xs tabular-nums', className)}
      {...props}
    />
  )
}

/** How many a card or a section holds, after its title: quieter than the title, and in the same box everywhere. */
function TitleCount({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      data-slot="title-count"
      className={cn(
        'rounded-full bg-muted px-1.5 text-xs font-normal text-muted-foreground tabular-nums',
        className,
      )}
      {...props}
    />
  )
}

export { Badge, badgeVariants, CountBadge, TitleCount }

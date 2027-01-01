import { Accordion as AccordionPrimitive } from '@base-ui/react/accordion'
import { ChevronRightIcon } from 'lucide-react'
import { cn } from 'cn'

function Accordion({ className, ...props }: AccordionPrimitive.Root.Props) {
  return (
    <AccordionPrimitive.Root
      data-slot="accordion"
      className={cn('flex w-full flex-col', className)}
      {...props}
    />
  )
}

function AccordionItem({ className, ...props }: AccordionPrimitive.Item.Props) {
  return (
    <AccordionPrimitive.Item
      data-slot="accordion-item"
      className={cn('not-last:border-b', className)}
      {...props}
    />
  )
}

function AccordionTrigger({ className, children, ...props }: AccordionPrimitive.Trigger.Props) {
  return (
    <AccordionPrimitive.Header className="flex">
      <AccordionPrimitive.Trigger
        data-slot="accordion-trigger"
        className={cn(
          'group/accordion-trigger flex min-w-0 flex-1 items-center gap-2 rounded-md py-2.5 text-left text-sm font-medium outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-disabled:pointer-events-none aria-disabled:opacity-50',
          className,
        )}
        {...props}
      >
        {/* The arrow before the words, as in every other fold (FoldSummary). */}
        <ChevronRightIcon
          data-slot="accordion-trigger-icon"
          aria-hidden
          className="pointer-events-none size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded/accordion-trigger:rotate-90 motion-reduce:transition-none"
        />
        {children}
      </AccordionPrimitive.Trigger>
    </AccordionPrimitive.Header>
  )
}

function AccordionContent({
  className,
  children,
  instant,
  ...props
}: AccordionPrimitive.Panel.Props & {
  /** Opens and closes without unfolding. */
  instant?: boolean
}) {
  return (
    <AccordionPrimitive.Panel
      data-slot="accordion-content"
      className={cn(
        'h-(--accordion-panel-height) overflow-hidden text-sm transition-[height] duration-base ease-enter data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none',
        instant && 'transition-none data-starting-style:h-(--accordion-panel-height)',
      )}
      {...props}
    >
      <div className={cn('pb-2.5', className)}>{children}</div>
    </AccordionPrimitive.Panel>
  )
}

export { Accordion, AccordionItem, AccordionTrigger, AccordionContent }

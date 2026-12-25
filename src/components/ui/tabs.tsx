import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'
import { createContext, memo, use, useEffect, useRef, useState } from 'react'

import { useMarkerTravel } from '#/lib/motion'

/** Whether these tabs have been drawn already: a panel drawn after them is one the person picked. */
const TabsDrawn = createContext(false)
/** The value of the active tab, for the marker: it slides when this changes. */
const TabsActive = createContext<unknown>(undefined)

function Tabs({ className, orientation = 'horizontal', onValueChange, ...props }: TabsPrimitive.Root.Props) {
  const [drawn, setDrawn] = useState(false)
  useEffect(() => setDrawn(true), [])
  // The active tab is the one given; tabs that keep their own state say which one was picked.
  const [picked, setPicked] = useState<unknown>(props.defaultValue)
  return (
    <TabsDrawn value={drawn}>
      <TabsActive value={props.value !== undefined ? props.value : picked}>
        <TabsPrimitive.Root
          data-slot="tabs"
          data-orientation={orientation}
          className={cn('group/tabs flex gap-2 data-horizontal:flex-col', className)}
          onValueChange={(value, details) => {
            setPicked(value)
            onValueChange?.(value, details)
          }}
          {...props}
        />
      </TabsActive>
    </TabsDrawn>
  )
}

const tabsListVariants = cva(
  'group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none',
  {
    variants: {
      variant: {
        default: 'bg-muted',
        line: 'gap-1 bg-transparent',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function TabsList({
  className,
  variant = 'default',
  children,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    >
      <TabsMarker />
      {children}
    </TabsPrimitive.List>
  )
}

// What the active tab wears in the default look, drawn once for the list and under its tabs: the plate,
// or the underline of a `line` list (drawn for that list only: a box under a plate would let its row scroll).
const tabsMarkerClass = [
  'motion-tab-marker pointer-events-none absolute top-0 left-0 rounded-md border border-transparent',
  'group-data-[variant=default]/tabs-list:bg-background group-data-[variant=default]/tabs-list:shadow-sm dark:group-data-[variant=default]/tabs-list:border-input dark:group-data-[variant=default]/tabs-list:bg-input/30',
  'group-data-[variant=line]/tabs-list:after:absolute group-data-[variant=line]/tabs-list:after:bg-foreground group-data-[variant=line]/tabs-list:group-data-horizontal/tabs:after:inset-x-0 group-data-[variant=line]/tabs-list:group-data-horizontal/tabs:after:bottom-[-5px] group-data-[variant=line]/tabs-list:group-data-horizontal/tabs:after:h-0.5 group-data-[variant=line]/tabs-list:group-data-vertical/tabs:after:inset-y-0 group-data-[variant=line]/tabs-list:group-data-vertical/tabs:after:-right-1 group-data-[variant=line]/tabs-list:group-data-vertical/tabs:after:w-0.5',
].join(' ')

/**
 * The marker of the active tab: it slides from the tab that was active to the one that is now (the
 * tab marker of src/styles/motion.css). The default look draws it; a look keeps its own active tab.
 * It is drawn again when the active tab changes or its list is resized, not each time the page around
 * it is: placing it measures the page.
 */
const TabsMarker = memo(function TabsMarker() {
  const marker = useRef<HTMLSpanElement>(null)
  const travel = useMarkerTravel(marker, use(TabsActive))
  return (
    <TabsPrimitive.Indicator
      ref={marker}
      data-slot="tabs-indicator"
      data-motion-travel={travel || undefined}
      className={tabsMarkerClass}
    />
  )
})

// A tab's look, also worn by chips that toggle on their own (src/components/Chips.tsx).
const tabsTriggerClass = [
  "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-medium whitespace-nowrap text-foreground/60 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  'group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent',
  'data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground',
  'after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100',
].join(' ')

function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab data-slot="tabs-trigger" className={cn(tabsTriggerClass, className)} {...props} />
}

function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  // A panel drawn with its tabs is simply there; one drawn later, for the tab the person picked, arrives.
  const [arrives] = useState(use(TabsDrawn))
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      // No stop of its own for Tab: it draws no focus ring, so the focus would be nowhere for one press.
      tabIndex={-1}
      data-motion-arrive={arrives || undefined}
      className={cn('flex-1 text-sm outline-none', className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants, tabsTriggerClass }

import { describe, expect, it } from 'vitest'

import { buttonVariants } from './button'

describe('buttonVariants, the classes of a link that looks like a button', () => {
  it('has one border colour, the variant’s: the clear one of the base would win over it', () => {
    const borders = (classes: string) => classes.split(' ').filter((name) => /^border-(?!\d)/.test(name))
    expect(borders(buttonVariants({ variant: 'outline' }))).toEqual(['border-border'])
    expect(borders(buttonVariants({ variant: 'outline', size: 'sm' }))).toEqual(['border-border'])
    expect(borders(buttonVariants())).toEqual(['border-transparent'])
  })
})

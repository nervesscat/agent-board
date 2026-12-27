import { describe, expect, it } from 'vitest'

import { leftAfterSending } from './sentDraft'

describe('leftAfterSending', () => {
  it('empties the box when nothing was typed after the send', () => {
    expect(leftAfterSending('First post', 'First post')).toBe('')
  })

  it('keeps the text typed after the send, without the space that followed the sent text', () => {
    expect(leftAfterSending('First post and then more', 'First post')).toBe('and then more')
    expect(leftAfterSending('First post\n\nOne more thing', 'First post')).toBe('One more thing')
  })

  it('keeps the whole box when it no longer starts with what was sent', () => {
    expect(leftAfterSending('Edited first post', 'First post')).toBe('Edited first post')
    expect(leftAfterSending('phase two', 'phase one')).toBe('phase two')
  })

  it('keeps the box as it is when nothing was sent', () => {
    expect(leftAfterSending('typed', '')).toBe('typed')
  })
})

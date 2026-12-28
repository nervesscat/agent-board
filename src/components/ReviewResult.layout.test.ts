import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, vars: Record<string, number | string> = {}) =>
      key === 'reviewResult.counts'
        ? `${vars.reproduced} reproduced · ${vars.traced} traced · ${vars.unverified} unverified`
        : key,
  }),
}))
vi.mock('#/lib/project', () => ({ useProject: () => ({ data: null }), repoLabel: () => 'api' }))
vi.mock('#/components/Actor', () => ({ Actor: ({ name }: { name: string }) => name }))
vi.mock('#/components/Markdown', () => ({ Markdown: ({ children }: { children: string }) => children }))
vi.mock('#/components/Thread', () => ({ Thread: () => null }))
vi.mock('#/components/ui/tooltip', () => ({
  Tip: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('#/components/ui/badge', () => ({
  Badge: ({ children }: { children: ReactNode }) => children,
}))
vi.mock('#/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogContent: ({ children }: { children: ReactNode }) => children,
  DialogHeader: ({ children }: { children: ReactNode }) => children,
  DialogTitle: ({ children }: { children: ReactNode }) => children,
}))

import { ReviewResultView } from './ReviewResult'

describe('the review result on a phone', () => {
  it('lets the content column shrink so the counts wrap and a wide table scrolls in its box', () => {
    const result = {
      id: 1,
      projectId: 1,
      repoId: 1,
      prNumber: 2,
      sha: 'abc1234b',
      verdict: 'SHIP',
      summaryMd: 'Summary',
      checks: { reliable: 'YES' },
      counts: { reproduced: 2, traced: 1, unverified: 0 },
      author: 'claude',
      createdAt: '2026-01-01T00:00:00Z',
    } as unknown as Parameters<typeof ReviewResultView>[0]['r']
    const html = renderToStaticMarkup(createElement(ReviewResultView, { r: result }))
    expect(html).toContain('class="min-w-0 space-y-4"')
    expect(html).toContain('class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"')
    expect(html).toContain('class="min-w-0 break-words text-xs text-muted-foreground"')
    expect(html).toContain('2 reproduced · 1 traced · 0 unverified')
  })
})

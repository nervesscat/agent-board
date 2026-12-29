// Types of desktop/app/reports.mjs for the TypeScript side (the board server imports the module).
export const MAX_BODY_BYTES: number
export const LOG_LINES: number
export const REPORTS_PER_HOUR: number
export const HOUR_MS: number
export const MAX_QUEUED: number
export const KINDS: readonly ['crash', 'bug']

export interface Report {
  kind: 'crash' | 'bug'
  message: string
  stack: string
  title?: string
  logLines: string[]
  version: string
  os: string
  glibc: string | null
  mode: string
  installId: string
  createdAt: string
  /** The id the report was made with (32 hex): set by enqueue, kept by the collector. */
  reportId?: string
}

export interface ReportInput {
  kind: string
  message?: string
  stack?: string
  title?: string
  logLines?: string[]
  version?: string
  os?: string
  glibc?: string | null
  mode?: string
  installId?: string
  createdAt?: string
}

export interface Home {
  dir: string
  user: string
}

export function localHome(): Home
export function scrubText(text: string, home?: Home): string
export function scrubLines(lines: string[], home?: Home): string[]
export function buildReport(input: ReportInput, home?: Home): Report
export function checkReport(
  input: unknown,
  home?: Home,
): { ok: true; report: Report } | { ok: false; status: number; error: string }
export function groupKey(report: { kind: string; message: string; stack: string }): string
export function reportTitle(report: { kind: string; message: string }): string
export function collectorUrl(env: Record<string, string | undefined>): string | null
export function readConsent(dataDir: string): boolean
export function writeConsent(dataDir: string, enabled: boolean): void
export function installId(dataDir: string): string
export function enqueue(
  dataDir: string,
  report: Report,
  now?: number,
): { ok: true; name: string } | { ok: false; reason: 'rate' }
export function pending(dataDir: string): { name: string; report: Report }[]
export function outboxSize(dataDir: string): { count: number; bytes: number }
export function sendReport(
  url: string,
  report: unknown,
  fetchImpl?: typeof fetch,
): Promise<{ status: number }>
export function flush(
  dataDir: string,
  opts: { url: string | null; fetch?: typeof fetch; now?: number },
): Promise<{ sent: number; dropped: number; kept: number }>
export function submit(
  dataDir: string,
  report: Report,
  opts: { url: string | null; fetch?: typeof fetch; now?: number; explicit?: boolean },
): Promise<{ state: 'off' | 'rate' | 'sent' | 'queued' | 'dropped' }>
export function systemFacts(): { os: string; glibc: string | null }

import type { APIRequestContext } from '@playwright/test'

import { expect, ok } from './fixtures'

/** The counts each default agent's report must carry (the board refuses any other set). */
const COUNTS: Record<string, string[]> = {
  spec: ['criteria', 'questions', 'offHost'],
  builder: ['criteria', 'findingsFixed', 'tests', 'appliedAsProposed', 'adapted', 'writtenAnew', 'discarded'],
  env: ['services', 'failures', 'browserKits', 'cliSandboxes'],
  verify: [
    'criteria',
    'passed',
    'failed',
    'unverified',
    'reproduced',
    'traced',
    'offHost',
    'browserProbesDone',
    'browserProbesNotDone',
  ],
  hunt: [
    'candidates',
    'dropped',
    'kept',
    'patchesWritten',
    'patchNone',
    'reproduced',
    'traced',
    'browserProbesDone',
    'browserProbesNotDone',
  ],
  refute: ['candidates', 'reproduced', 'traced', 'refuted', 'major', 'medium', 'minor'],
  merge: ['conflicts', 'testsRun', 'newFailures'],
  intent: ['asks', 'doneAsAsked', 'doneDifferently', 'notDone', 'cannotJudge'],
  runner: ['phases', 'findings', 'rounds'],
}

/**
 * One run report written through the board's MCP, as an agent, and answered by the stored row. This is
 * the path a subagent takes before it hands back. Counts the test does not name are 0 for a default agent.
 */
export async function writeReport(
  agent: APIRequestContext,
  projectId: number,
  ticketId: number,
  fields: Record<string, unknown>,
) {
  // The counts a default agent's report must carry (the board refuses any other set) and the section it
  // needs are filled when the test does not name them.
  const filled: Record<string, unknown> = {
    ...fields,
    sections: fields.sections ?? { brief: 'Test brief.' },
  }
  const kind = String(filled.agent ?? '')
  const keys = COUNTS[kind]
  const zeros = keys && Object.fromEntries(keys.map((k) => [k, 0]))
  const counts = keys ? { ...zeros, ...(filled.counts as Record<string, number> | undefined) } : filled.counts
  const res = await agent.post('/api/mcp', {
    headers: { accept: 'application/json, text/event-stream' },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'write_run_report',
        arguments: { projectId, ticketId, ...filled, ...(counts ? { counts } : {}) },
      },
    },
  })
  const body = await ok<{ result: { isError?: boolean; content: { text: string }[] } }>(res)
  expect(body.result.isError, body.result.content[0]?.text).toBeUndefined()
  return JSON.parse(body.result.content[0]!.text) as { id: number; durationMs: number }
}

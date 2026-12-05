import { config } from './config'
import { runClaudeCommand } from './claude'
import { mintAgentToken } from './tokens'

/**
 * Registers the board's MCP server with Claude Code on this machine, as the Connect step 1 line does by hand:
 * `claude mcp add --transport http --scope user board <boardUrl>/api/mcp` with the Bearer token of an agent
 * token the board mints for it. Runs the claude CLI with argv (no shell). Nothing changes when the server is
 * already registered at that address; an entry named `board` at another address is left alone and reported,
 * so the user removes it themselves.
 *
 * The token is named `name`, the name the Connect an agent page shows (a random one until the person types
 * another), so the agent is that name on the board, not a fixed one.
 */

export type McpConnectStatus = 'connected' | 'already' | 'failed'

export interface McpConnectResult {
  status: McpConnectStatus
  at: string
  /** Why it failed; never the token. */
  reason?: string
}

/** The name the server is registered under, the one the Command line uses too. */
const NAME = 'board'

const OTHER_ADDRESS =
  `Claude Code already has a board entry at another address, so it was not changed. ` +
  `Remove it with: claude mcp remove ${NAME} --scope user, then connect again.`

export async function connectClaudeMcp(
  name: string,
  boardUrl: string = config.boardUrl,
  now = new Date(),
): Promise<McpConnectResult> {
  const at = now.toISOString()
  const url = `${boardUrl}/api/mcp`
  // The minted token, once there is one: cut out of any text an answer or a log could carry.
  let token = ''
  const failed = (said: string): McpConnectResult => ({
    status: 'failed',
    at,
    reason: token ? said.split(token).join('<token>') : said,
  })
  try {
    const got = await runClaudeCommand(['mcp', 'get', NAME])
    if (got.code === 0) {
      if (got.stdout.includes(url)) return { status: 'already', at }
      return failed(OTHER_ADDRESS)
    }
    token = mintAgentToken(name).token
    const added = await runClaudeCommand([
      'mcp',
      'add',
      '--transport',
      'http',
      '--scope',
      'user',
      NAME,
      url,
      '--header',
      `Authorization: Bearer ${token}`,
    ])
    if (added.code !== 0)
      return failed(`claude mcp add exited with ${added.code ?? added.signal}: ${added.stderr.trim()}`)
    return { status: 'connected', at }
  } catch (err) {
    // A claude that cannot start, or outlives its timeout: the runner's own message, which names no token.
    return failed((err as Error).message)
  }
}

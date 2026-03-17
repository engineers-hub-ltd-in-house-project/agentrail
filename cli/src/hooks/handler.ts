import type { AgentAdapter, AgentrailEvent } from './adapters/types'
import { ClaudeCodeAdapter } from './adapters/claude-code'
import { ApiClient } from '../client/api'

const adapters: Record<string, AgentAdapter> = {
  'claude-code': new ClaudeCodeAdapter(),
}

export function getAdapter(agentType: string): AgentAdapter {
  const adapter = adapters[agentType]
  if (!adapter) {
    throw new Error(
      `Unknown agent type: ${agentType}. Supported: ${Object.keys(adapters).join(', ')}`
    )
  }
  return adapter
}

export async function handleHookEvent(
  eventType: string,
  agentType: string,
  stdin: string
): Promise<void> {
  const adapter = getAdapter(agentType)
  const event: AgentrailEvent = adapter.parseInput(stdin)

  // Override event_type with the CLI argument if provided
  if (eventType) {
    event.event_type = eventType.replace(/-/g, '_')
  }

  // Phase 1: no guardrail evaluation, just log and send
  const apiUrl = process.env.AGENTRAIL_API_URL
  const sessionId = process.env.AGENTRAIL_SESSION_ID

  if (!apiUrl || !sessionId) {
    process.stderr.write(
      'agentrail: AGENTRAIL_API_URL and AGENTRAIL_SESSION_ID environment variables are required\n'
    )
    return
  }

  const client = new ApiClient(apiUrl, sessionId)
  await client.postEvents([event])
}

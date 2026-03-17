import type { AgentAdapter, AgentrailEvent, GuardrailRule } from './types'

function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str
  return str.slice(0, maxLength) + '...[truncated]'
}

function toSnakeCase(eventName: string): string {
  return eventName
    .replace(/([A-Z])/g, '_$1')
    .toLowerCase()
    .replace(/^_/, '')
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly agentType = 'claude-code'

  parseInput(stdin: string): AgentrailEvent {
    const input = JSON.parse(stdin) as {
      session_id: string
      hook_event_name: string
      tool_name?: string
      tool_input?: Record<string, unknown>
      tool_response?: {
        exit_code: number
        stdout: string
        stderr: string
      }
      cwd?: string
      transcript_path?: string
      permission_mode?: string
    }

    const event: AgentrailEvent = {
      agent_type: this.agentType,
      session_id: input.session_id,
      event_type: toSnakeCase(input.hook_event_name),
      tool_name: input.tool_name ?? '',
      action: 'log',
      input_summary: input.tool_input ? truncate(JSON.stringify(input.tool_input), 10240) : '',
      timestamp: new Date().toISOString(),
    }

    if (input.tool_response) {
      event.output_summary = truncate(
        JSON.stringify({
          exit_code: input.tool_response.exit_code,
          stdout: input.tool_response.stdout,
          stderr: input.tool_response.stderr,
        }),
        10240
      )
    }

    if (input.cwd || input.transcript_path) {
      event.metadata = {
        cwd: input.cwd,
        transcript_path: input.transcript_path,
        permission_mode: input.permission_mode,
      }
    }

    return event
  }

  formatBlockResponse(rule: GuardrailRule): string {
    return JSON.stringify({
      decision: 'block',
      reason: `[${rule.id}] ${rule.message}`,
    })
  }

  getBlockExitCode(): number {
    return 0
  }
}

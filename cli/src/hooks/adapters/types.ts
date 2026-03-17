export interface AgentrailEvent {
  agent_type: string
  session_id: string
  event_type: string
  tool_name: string
  action: 'allow' | 'block' | 'log'
  input_summary: string
  output_summary?: string
  duration_ms?: number
  metadata?: Record<string, unknown>
  timestamp: string
}

export interface GuardrailRule {
  id: string
  category: string
  severity: string
  pattern: RegExp
  message: string
}

export interface AgentAdapter {
  readonly agentType: string
  parseInput(stdin: string): AgentrailEvent
  formatBlockResponse(rule: GuardrailRule): string
  getBlockExitCode(): number
}

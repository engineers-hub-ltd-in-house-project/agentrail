export interface User {
  id: string
  email: string
  name: string
  avatarUrl: string
}

export interface AgentSession {
  id: string
  user_id: string
  agent_type: string
  project_path: string | null
  started_at: string
  ended_at: string | null
  metadata_json: string | null
  event_count?: number
}

export interface AgentEvent {
  id: string
  session_id: string
  event_type: string
  tool_name: string | null
  action: 'allow' | 'block' | 'log'
  input_summary: string | null
  output_summary: string | null
  duration_ms: number | null
  guardrail_rule_id: string | null
  guardrail_category: string | null
  guardrail_severity: string | null
  timestamp: string
  metadata_json: string | null
}

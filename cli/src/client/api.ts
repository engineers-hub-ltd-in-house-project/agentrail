import type { AgentrailEvent } from '../hooks/adapters/types'

export class ApiClient {
  private baseUrl: string
  private sessionId: string

  constructor(baseUrl: string, sessionId: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.sessionId = sessionId
  }

  async postEvents(events: AgentrailEvent[]): Promise<void> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 5000)

    try {
      const response = await fetch(`${this.baseUrl}/api/events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.sessionId}`,
        },
        body: JSON.stringify(events.length === 1 ? events[0] : events),
        signal: controller.signal,
      })

      if (!response.ok) {
        const body = await response.text()
        throw new Error(`API error ${response.status}: ${body}`)
      }
    } finally {
      clearTimeout(timeoutId)
    }
  }

  async createAgentSession(agentType: string, projectPath?: string): Promise<string> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 5000)

    try {
      const response = await fetch(`${this.baseUrl}/api/sessions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.sessionId}`,
        },
        body: JSON.stringify({ agent_type: agentType, project_path: projectPath }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const body = await response.text()
        throw new Error(`API error ${response.status}: ${body}`)
      }

      const data = (await response.json()) as { id: string }
      return data.id
    } finally {
      clearTimeout(timeoutId)
    }
  }
}

import { authStore } from './stores/auth'
import { push } from 'svelte-spa-router'

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8787'

export class APIError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'APIError'
    this.status = status
  }
}

function getSessionId(): string | null {
  let sessionId: string | null = null
  authStore.subscribe((state) => {
    sessionId = state.sessionId
  })()
  return sessionId
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  overrideSessionId?: string
): Promise<T> {
  const sessionId = overrideSessionId || getSessionId()
  const headers: HeadersInit = {}

  if (sessionId) {
    headers['Authorization'] = `Bearer ${sessionId}`
  }

  if (body) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  })

  if (response.status === 401) {
    authStore.clearUser()
    push('/')
    throw new APIError('Unauthorized', 401)
  }

  if (!response.ok) {
    const data = await response.json().catch(() => ({ error: 'Unknown error' }))
    throw new APIError(data.error || 'Request failed', response.status)
  }

  return response.json()
}

export const api = {
  baseUrl: API_BASE_URL,
  get: <T>(path: string, overrideSessionId?: string) =>
    request<T>('GET', path, undefined, overrideSessionId),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
}

import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { initializeLucia, initializeGoogle } from './auth'
import { authMiddleware } from './middleware'
import { generateState, generateCodeVerifier } from 'arctic'
import { z } from 'zod'
import type { Bindings, AuthVariables } from './types'

const app = new Hono<{ Bindings: Bindings; Variables: AuthVariables }>()

// CORS
app.use(
  '*',
  cors({
    origin: (origin) => origin,
    allowHeaders: ['Content-Type', 'Authorization'],
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    credentials: true,
  })
)

// Health check
app.get('/health', (c) => c.json({ status: 'ok' }))

// ============================
// Auth routes (no middleware)
// ============================

app.get('/auth/google', async (c) => {
  const google = initializeGoogle(c.env)
  const state = generateState()
  const codeVerifier = generateCodeVerifier()
  const url = google.createAuthorizationURL(state, codeVerifier, ['openid', 'email', 'profile'])

  return c.json({ url: url.toString(), state, codeVerifier })
})

app.get('/auth/google/callback', async (c) => {
  const code = c.req.query('code')
  const state = c.req.query('state')
  const frontendUrl = c.env.FRONTEND_URL || 'http://localhost:5173'
  return c.redirect(`${frontendUrl}/#/callback?code=${code}&state=${state}`)
})

const exchangeSchema = z.object({
  code: z.string(),
  state: z.string(),
  storedState: z.string(),
  codeVerifier: z.string(),
})

app.post('/auth/google/exchange', async (c) => {
  const body = await c.req.json()
  const parsed = exchangeSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request' }, 400)
  }

  const { code, state, storedState, codeVerifier } = parsed.data
  if (state !== storedState) {
    return c.json({ error: 'State mismatch' }, 400)
  }

  const google = initializeGoogle(c.env)
  const tokens = await google.validateAuthorizationCode(code, codeVerifier)

  const googleUser = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${tokens.accessToken()}` },
  }).then((r) => r.json() as Promise<{ sub: string; email: string; name: string; picture: string }>)

  const db = c.env.DB
  const lucia = initializeLucia(db)

  // Check if user exists
  const existingUser = await db
    .prepare('SELECT id FROM users WHERE google_id = ?')
    .bind(googleUser.sub)
    .first<{ id: string }>()

  let userId: string

  if (existingUser) {
    userId = existingUser.id
    await db
      .prepare('UPDATE users SET name = ?, avatar_url = ? WHERE id = ?')
      .bind(googleUser.name, googleUser.picture, userId)
      .run()
  } else {
    userId = crypto.randomUUID()
    await db
      .prepare('INSERT INTO users (id, google_id, email, name, avatar_url) VALUES (?, ?, ?, ?, ?)')
      .bind(userId, googleUser.sub, googleUser.email, googleUser.name, googleUser.picture)
      .run()
  }

  const session = await lucia.createSession(userId, {})
  return c.json({ sessionId: session.id })
})

app.get('/auth/user', async (c) => {
  const sessionId = c.req.header('Authorization')?.replace('Bearer ', '')
  if (!sessionId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const lucia = initializeLucia(c.env.DB)
  const { session, user } = await lucia.validateSession(sessionId)
  if (!session || !user) {
    return c.json({ error: 'Invalid session' }, 401)
  }

  return c.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
    },
  })
})

app.post('/auth/logout', authMiddleware, async (c) => {
  const session = c.get('session')
  const lucia = initializeLucia(c.env.DB)
  await lucia.invalidateSession(session.id)
  return c.json({ success: true })
})

// ============================
// Sessions CRUD (auth required)
// ============================

const createSessionSchema = z.object({
  agent_type: z.string().default('claude-code'),
  project_path: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

app.post('/api/sessions', authMiddleware, async (c) => {
  const body = await c.req.json()
  const parsed = createSessionSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }

  const user = c.get('user')
  const { agent_type, project_path, metadata } = parsed.data
  const id = crypto.randomUUID()

  await c.env.DB.prepare(
    'INSERT INTO agent_sessions (id, user_id, agent_type, project_path, metadata_json) VALUES (?, ?, ?, ?, ?)'
  )
    .bind(id, user.id, agent_type, project_path ?? null, metadata ? JSON.stringify(metadata) : null)
    .run()

  return c.json({ id, agent_type, project_path }, 201)
})

app.get('/api/sessions', authMiddleware, async (c) => {
  const user = c.get('user')
  const page = parseInt(c.req.query('page') ?? '1', 10)
  const perPage = parseInt(c.req.query('per_page') ?? '20', 10)
  const offset = (page - 1) * perPage

  const [countResult, sessionsResult] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) as total FROM agent_sessions WHERE user_id = ?')
      .bind(user.id)
      .first<{ total: number }>(),
    c.env.DB.prepare(
      'SELECT s.*, (SELECT COUNT(*) FROM events WHERE session_id = s.id) as event_count FROM agent_sessions s WHERE s.user_id = ? ORDER BY s.started_at DESC LIMIT ? OFFSET ?'
    )
      .bind(user.id, perPage, offset)
      .all(),
  ])

  return c.json({
    sessions: sessionsResult.results,
    total: countResult?.total ?? 0,
    page,
    per_page: perPage,
  })
})

app.get('/api/sessions/:id', authMiddleware, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')

  const session = await c.env.DB.prepare(
    'SELECT * FROM agent_sessions WHERE id = ? AND user_id = ?'
  )
    .bind(id, user.id)
    .first()

  if (!session) {
    return c.json({ error: 'Session not found' }, 404)
  }

  const events = await c.env.DB.prepare(
    'SELECT * FROM events WHERE session_id = ? ORDER BY timestamp ASC'
  )
    .bind(id)
    .all()

  return c.json({ session, events: events.results })
})

const updateSessionSchema = z.object({
  ended_at: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

app.put('/api/sessions/:id', authMiddleware, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')

  const existing = await c.env.DB.prepare(
    'SELECT id FROM agent_sessions WHERE id = ? AND user_id = ?'
  )
    .bind(id, user.id)
    .first()

  if (!existing) {
    return c.json({ error: 'Session not found' }, 404)
  }

  const body = await c.req.json()
  const parsed = updateSessionSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }

  const { ended_at, metadata } = parsed.data

  if (ended_at) {
    await c.env.DB.prepare('UPDATE agent_sessions SET ended_at = ? WHERE id = ?')
      .bind(ended_at, id)
      .run()
  }
  if (metadata) {
    await c.env.DB.prepare('UPDATE agent_sessions SET metadata_json = ? WHERE id = ?')
      .bind(JSON.stringify(metadata), id)
      .run()
  }

  return c.json({ success: true })
})

app.delete('/api/sessions/:id', authMiddleware, async (c) => {
  const user = c.get('user')
  const id = c.req.param('id')

  const existing = await c.env.DB.prepare(
    'SELECT id FROM agent_sessions WHERE id = ? AND user_id = ?'
  )
    .bind(id, user.id)
    .first()

  if (!existing) {
    return c.json({ error: 'Session not found' }, 404)
  }

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM events WHERE session_id = ?').bind(id),
    c.env.DB.prepare('DELETE FROM agent_sessions WHERE id = ?').bind(id),
  ])

  return c.json({ success: true })
})

// ============================
// Events (auth required)
// ============================

const eventSchema = z.object({
  session_id: z.string(),
  event_type: z.string(),
  tool_name: z.string().optional(),
  action: z.enum(['allow', 'block', 'log']),
  input_summary: z.string().optional(),
  output_summary: z.string().optional(),
  duration_ms: z.number().optional(),
  guardrail_rule_id: z.string().optional(),
  guardrail_category: z.string().optional(),
  guardrail_severity: z.string().optional(),
  timestamp: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const eventsBodySchema = z.union([eventSchema, z.array(eventSchema)])

app.post('/api/events', authMiddleware, async (c) => {
  const user = c.get('user')
  const body = await c.req.json()
  const parsed = eventsBodySchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ error: 'Invalid request', details: parsed.error.issues }, 400)
  }

  const events = Array.isArray(parsed.data) ? parsed.data : [parsed.data]

  // Verify session ownership for all unique session_ids
  const sessionIds = [...new Set(events.map((e) => e.session_id))]
  for (const sessionId of sessionIds) {
    const session = await c.env.DB.prepare(
      'SELECT id FROM agent_sessions WHERE id = ? AND user_id = ?'
    )
      .bind(sessionId, user.id)
      .first()

    if (!session) {
      return c.json({ error: `Session ${sessionId} not found or not owned by user` }, 404)
    }
  }

  const statements = events.map((event) => {
    const id = crypto.randomUUID()
    return c.env.DB.prepare(
      'INSERT INTO events (id, session_id, event_type, tool_name, action, input_summary, output_summary, duration_ms, guardrail_rule_id, guardrail_category, guardrail_severity, timestamp, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      id,
      event.session_id,
      event.event_type,
      event.tool_name ?? null,
      event.action,
      event.input_summary ?? null,
      event.output_summary ?? null,
      event.duration_ms ?? null,
      event.guardrail_rule_id ?? null,
      event.guardrail_category ?? null,
      event.guardrail_severity ?? null,
      event.timestamp,
      event.metadata ? JSON.stringify(event.metadata) : null
    )
  })

  await c.env.DB.batch(statements)

  return c.json({ inserted: events.length }, 201)
})

app.get('/api/events', authMiddleware, async (c) => {
  const user = c.get('user')
  const sessionId = c.req.query('session_id')
  if (!sessionId) {
    return c.json({ error: 'session_id is required' }, 400)
  }

  // Verify session ownership
  const session = await c.env.DB.prepare(
    'SELECT id FROM agent_sessions WHERE id = ? AND user_id = ?'
  )
    .bind(sessionId, user.id)
    .first()

  if (!session) {
    return c.json({ error: 'Session not found' }, 404)
  }

  const events = await c.env.DB.prepare(
    'SELECT * FROM events WHERE session_id = ? ORDER BY timestamp ASC'
  )
    .bind(sessionId)
    .all()

  return c.json({ events: events.results })
})

export default app

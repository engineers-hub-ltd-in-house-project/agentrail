import { createMiddleware } from 'hono/factory'
import { initializeLucia } from './auth'
import type { Bindings, AuthVariables } from './types'

export const authMiddleware = createMiddleware<{
  Bindings: Bindings
  Variables: AuthVariables
}>(async (c, next) => {
  const sessionId = c.req.header('Authorization')?.replace('Bearer ', '')
  if (!sessionId) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const lucia = initializeLucia(c.env.DB)
  const { session, user } = await lucia.validateSession(sessionId)

  if (!session || !user) {
    return c.json({ error: 'Invalid session' }, 401)
  }

  c.set('user', user)
  c.set('session', session)
  await next()
})

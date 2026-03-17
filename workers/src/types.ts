import type { User, Session } from 'lucia'

export type Bindings = {
  DB: D1Database
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
  GOOGLE_REDIRECT_URI: string
  FRONTEND_URL: string
  ENVIRONMENT: string
}

export type AuthVariables = {
  user: User
  session: Session
}

export interface OAuthParams {
  code: string | null
  state: string | null
}

export function parseOAuthParams(hash: string): OAuthParams {
  const hashParts = hash.split('?')
  const params = new URLSearchParams(hashParts[1] || '')
  return {
    code: params.get('code'),
    state: params.get('state'),
  }
}

export function validateOAuthCallback(params: {
  code: string | null
  state: string | null
  storedState: string | null
  codeVerifier: string | null
}): { valid: true } | { valid: false; reason: string } {
  if (!params.code) return { valid: false, reason: 'Missing code' }
  if (!params.state) return { valid: false, reason: 'Missing state' }
  if (!params.storedState) return { valid: false, reason: 'Missing stored state' }
  if (!params.codeVerifier) return { valid: false, reason: 'Missing code verifier' }
  if (params.state !== params.storedState) return { valid: false, reason: 'State mismatch' }
  return { valid: true }
}

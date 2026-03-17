<script lang="ts">
  import { onMount } from 'svelte'
  import { api } from '$lib/api'
  import { authStore } from '$lib/stores/auth'
  import { replace } from 'svelte-spa-router'
  import { parseOAuthParams, validateOAuthCallback } from '$lib/utils/oauth'
  import type { User } from '$lib/types'

  let error = $state('')
  let processing = $state(true)

  onMount(async () => {
    const { code, state } = parseOAuthParams(window.location.hash)
    const storedState = localStorage.getItem('oauth_state')
    const codeVerifier = localStorage.getItem('code_verifier')

    const validation = validateOAuthCallback({ code, state, storedState, codeVerifier })
    if (!validation.valid) {
      error = 'Authentication failed. Redirecting...'
      processing = false
      setTimeout(() => replace('/'), 3000)
      return
    }

    try {
      const response = await fetch(`${api.baseUrl}/auth/google/exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, state, storedState, codeVerifier }),
      })

      if (!response.ok) {
        throw new Error('Authentication failed')
      }

      const data = await response.json()
      if (data.error) {
        throw new Error(data.error)
      }

      const userResponse = await api.get<{ user: User }>('/auth/user', data.sessionId)
      authStore.setUser(userResponse.user, data.sessionId)

      localStorage.removeItem('oauth_state')
      localStorage.removeItem('code_verifier')

      replace('/dashboard')
    } catch (err) {
      console.error('Authentication error:', err)
      error = 'Authentication failed. Redirecting...'
      processing = false
      setTimeout(() => replace('/'), 3000)
    }
  })
</script>

<div class="min-h-screen flex items-center justify-center bg-gray-50">
  <div class="max-w-md w-full space-y-8 p-8 bg-white rounded-xl shadow-sm text-center">
    {#if processing}
      <div class="space-y-4">
        <div class="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-500 mx-auto"></div>
        <p class="text-gray-600">Authenticating...</p>
      </div>
    {:else if error}
      <div class="space-y-4">
        <p class="text-red-800">{error}</p>
        <p class="text-sm text-gray-500">Redirecting to login...</p>
      </div>
    {/if}
  </div>
</div>

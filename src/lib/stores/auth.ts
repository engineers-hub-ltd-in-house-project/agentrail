import { writable, get } from 'svelte/store'
import type { User } from '../types'

interface AuthState {
  user: User | null
  sessionId: string | null
  loading: boolean
  initialized: boolean
}

const createAuthStore = () => {
  const { subscribe, set, update } = writable<AuthState>({
    user: null,
    sessionId: localStorage.getItem('sessionId'),
    loading: false,
    initialized: false,
  })

  return {
    subscribe,
    setUser: (user: User, sessionId: string) => {
      localStorage.setItem('sessionId', sessionId)
      set({ user, sessionId, loading: false, initialized: true })
    },
    clearUser: () => {
      localStorage.removeItem('sessionId')
      set({ user: null, sessionId: null, loading: false, initialized: true })
    },
    setLoading: (loading: boolean) => {
      update((state) => ({ ...state, loading }))
    },
    async restoreSession() {
      const state = get({ subscribe })
      if (!state.sessionId) {
        set({ user: null, sessionId: null, loading: false, initialized: true })
        return
      }

      update((s) => ({ ...s, loading: true }))

      try {
        const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8787'
        const response = await fetch(`${API_BASE_URL}/auth/user`, {
          headers: {
            Authorization: `Bearer ${state.sessionId}`,
          },
        })

        if (!response.ok) {
          localStorage.removeItem('sessionId')
          set({ user: null, sessionId: null, loading: false, initialized: true })
          return
        }

        const data = await response.json()
        set({ user: data.user, sessionId: state.sessionId, loading: false, initialized: true })
      } catch {
        localStorage.removeItem('sessionId')
        set({ user: null, sessionId: null, loading: false, initialized: true })
      }
    },
  }
}

export const authStore = createAuthStore()

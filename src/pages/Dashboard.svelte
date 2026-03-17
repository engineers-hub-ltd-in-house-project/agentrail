<script lang="ts">
  import { onMount } from 'svelte'
  import { api } from '$lib/api'
  import { authStore } from '$lib/stores/auth'
  import type { AgentSession } from '$lib/types'

  let sessions = $state<AgentSession[]>([])
  let total = $state(0)
  let loading = $state(true)
  let error = $state('')

  onMount(async () => {
    await loadSessions()
  })

  async function loadSessions() {
    loading = true
    error = ''
    try {
      const data = await api.get<{
        sessions: AgentSession[]
        total: number
        page: number
        per_page: number
      }>('/api/sessions')
      sessions = data.sessions
      total = data.total
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to load sessions'
    } finally {
      loading = false
    }
  }

  async function handleLogout() {
    try {
      await api.post('/auth/logout')
    } catch {
      // ignore
    }
    authStore.clearUser()
  }

  function formatDate(dateStr: string | null): string {
    if (!dateStr) return '-'
    return new Date(dateStr).toLocaleString('ja-JP')
  }
</script>

<div class="min-h-screen bg-gray-50">
  <nav class="bg-white border-b border-gray-200">
    <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
      <div class="flex justify-between h-16 items-center">
        <h1 class="text-xl font-bold text-gray-900">agentrail</h1>
        <div class="flex items-center gap-4">
          {#if $authStore.user}
            <span class="text-sm text-gray-600">{$authStore.user.name}</span>
          {/if}
          <button onclick={handleLogout} class="text-sm text-gray-500 hover:text-gray-700">
            Logout
          </button>
        </div>
      </div>
    </div>
  </nav>

  <main class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
    <div class="flex justify-between items-center mb-6">
      <h2 class="text-lg font-semibold text-gray-900">Agent Sessions</h2>
      <span class="text-sm text-gray-500">{total} sessions</span>
    </div>

    {#if loading}
      <div class="flex justify-center py-12">
        <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500"></div>
      </div>
    {:else if error}
      <div class="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-lg text-sm">
        {error}
      </div>
    {:else if sessions.length === 0}
      <div class="text-center py-12 text-gray-500">
        <p class="text-lg mb-2">No sessions yet</p>
        <p class="text-sm">Sessions will appear here when the agentrail CLI sends events.</p>
      </div>
    {:else}
      <div class="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
        <table class="min-w-full divide-y divide-gray-200">
          <thead class="bg-gray-50">
            <tr>
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                >Agent</th
              >
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                >Project</th
              >
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                >Started</th
              >
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                >Ended</th
              >
              <th
                class="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider"
                >Events</th
              >
            </tr>
          </thead>
          <tbody class="bg-white divide-y divide-gray-200">
            {#each sessions as session (session.id)}
              <tr class="hover:bg-gray-50">
                <td class="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">
                  {session.agent_type}
                </td>
                <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {session.project_path ?? '-'}
                </td>
                <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {formatDate(session.started_at)}
                </td>
                <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {formatDate(session.ended_at)}
                </td>
                <td class="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                  {session.event_count ?? 0}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </main>
</div>

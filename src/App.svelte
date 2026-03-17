<script lang="ts">
  import Router from 'svelte-spa-router'
  import { onMount } from 'svelte'
  import Login from './pages/Login.svelte'
  import Callback from './pages/Callback.svelte'
  import Dashboard from './pages/Dashboard.svelte'
  import { authStore } from '$lib/stores/auth'
  import { wrapRoute } from '$lib/utils/router'

  onMount(() => {
    authStore.restoreSession()
  })

  const routes = {
    '/': wrapRoute({
      component: Login,
      conditions: [() => $authStore.sessionId === null],
    }),
    '/callback': Callback,
    '/dashboard': wrapRoute({
      component: Dashboard,
      conditions: [() => $authStore.sessionId !== null],
    }),
  }

  function conditionsFailed() {
    if ($authStore.sessionId) {
      window.location.hash = '#/dashboard'
    } else {
      window.location.hash = '#/'
    }
  }
</script>

{#if !$authStore.initialized}
  <div class="min-h-screen flex items-center justify-center bg-gray-50">
    <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500"></div>
  </div>
{:else}
  <Router {routes} on:conditionsFailed={conditionsFailed} />
{/if}

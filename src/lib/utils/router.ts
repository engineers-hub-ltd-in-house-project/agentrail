import { wrap, type WrapOptions } from 'svelte-spa-router/wrap'
import type { ComponentType } from 'svelte'

type RouteOptions = Omit<WrapOptions, 'component' | 'asyncComponent'> & {
  component: unknown
}

export function wrapRoute(options: RouteOptions) {
  return wrap({
    ...options,
    component: options.component as unknown as ComponentType,
  })
}

import { readFileSync } from 'node:fs'

import type { Context } from '@deepseek-ai/cordis'

import { notifyCatalogChange, registerProviders } from './host/provider.js'
import type { ProviderRegistration, SkillCenterContext } from './host/provider.js'
import { registerRoutes } from './host/routes.js'
import { SkillStore } from './host/store.js'
import { registerCreateTool } from './host/tool.js'
import type { ToolHost } from './host/tool.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

export const name = 'dsh-skill-center'
export const version = pkg.version
// Optional services resolve lazily: a missing tools/webServer only degrades one surface.
export const inject = ['skills']

type InjectionHost = {
  inject?: (deps: string[], callback: (scope: Context) => unknown) => unknown
}

/** Let Cordis own the optional-service lifetime instead of probing once during apply. */
function registerWhenAvailable(
  ctx: Context,
  service: string,
  register: (scope: Context) => () => void,
): () => void {
  const host = ctx as unknown as InjectionHost
  if (typeof host.inject === 'function') {
    host.inject([service], scope => register(scope))
    return (): void => {}
  }
  return register(ctx)
}

/**
 * Register every Cordis effect before returning.
 *
 * rc.3+ makes `skills.registerProvider()`, slot registrations, and event
 * listeners create ownership effects. They therefore must run while this
 * plugin fiber is active; awaiting storage here can resume after disposal and
 * fail with `cannot create effect on inactive context`.
 */
export function apply(ctx: Context): () => void {
  const center = ctx as unknown as SkillCenterContext
  const store = new SkillStore(ctx)

  let registration: ProviderRegistration | undefined
  const deps = {
    ctx: center,
    store,
    onChanged: (): void => {
      if (registration) notifyCatalogChange(center, registration)
    },
    syncAgents: (): void => {
      registration?.syncAgents()
    },
  }

  registration = registerProviders(center, store)
  const disposeTool = registerWhenAvailable(
    ctx,
    'tools',
    scope => registerCreateTool(scope as unknown as ToolHost, deps),
  )
  const disposeRoutes = registerWhenAvailable(ctx, 'webServer', scope => registerRoutes(scope, deps, version))

  return (): void => {
    try {
      disposeRoutes()
    } catch {
      /* ignore */
    }
    try {
      disposeTool()
    } catch {
      /* ignore */
    }
    registration?.dispose()
    void store.close()
  }
}

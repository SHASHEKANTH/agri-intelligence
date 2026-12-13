import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('pages left out of a build', () => {
  it('keeps every page by default', async () => {
    const nav = await import('@/config/navigation')
    expect(nav.NAV_ITEMS.some((i) => i.key === 'simulation')).toBe(true)
    expect(nav.LEGACY_REDIRECTS['/simulator']).toBe('/what-if')
  })

  it('drops the What-if page, its old URL and the assistant shortcut when VITE_HIDE_PAGES lists it', async () => {
    vi.stubEnv('VITE_HIDE_PAGES', 'simulation')
    vi.resetModules()
    const nav = await import('@/config/navigation')
    const tools = await import('@/components/assistant/useAssistantTools')
    expect(nav.NAV_ITEMS.some((i) => i.key === 'simulation')).toBe(false)
    expect(nav.NAV_ITEMS.some((i) => i.key === 'bestMarket')).toBe(true)
    expect(nav.LEGACY_REDIRECTS['/simulator']).toBeUndefined()
    expect(tools.resolvePage('what if')).toBeNull()
    expect(tools.resolvePage('best market')).toBe('bestMarket')
  })
})

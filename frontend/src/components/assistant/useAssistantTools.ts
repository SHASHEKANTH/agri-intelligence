import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useMarket } from '@/context/MarketContext'
import { NAV_ITEMS, type NavKey } from '@/config/navigation'
import { HELP_TOPICS } from '@/config/help'
import { api, describeError } from '@/lib/api'

/**
 * Client tools for the AgriSense voice agent.
 *
 * Data tools forward validated parameters to the read-only backend tools (POST /assistant/tools/{name}).
 * Navigation tools only move between the app's own pages and set its own filters: page ids come from
 * NAV_ITEMS, crops/states/mandis are resolved against the app's own lists. There is no tool that runs
 * code, opens an outside URL, or changes stored records. Each navigation tool reports what actually
 * happened only after the router has moved.
 */

export const DATA_TOOLS = [
  'get_market_prices',
  'get_price_forecast',
  'get_best_market',
  'get_supply_demand',
  'run_market_simulation',
  'get_crop_information',
  'get_website_help',
  'get_available_locations',
] as const

export const NAV_TOOLS = [
  'navigate_to_page',
  'select_crop',
  'select_state',
  'select_district',
  'select_market',
  'set_date_range',
  'open_help_section',
  'show_price_chart',
  'show_forecast',
] as const

/** Pages that read ?crop= from the URL. */
const CROP_PAGES = new Set(['/mandi-prices', '/best-market', '/price-prediction', '/market-signals', '/what-if', '/reports'])

/** A few spoken synonyms → page ids (the agent is told to use the ids; this only helps when it doesn't). */
const PAGE_SYNONYMS: Record<string, NavKey> = {
  dashboard: 'home',
  home: 'home',
  prices: 'mandiPrices',
  mandi: 'mandiPrices',
  best: 'bestMarket',
  forecast: 'pricePrediction',
  prediction: 'pricePrediction',
  alerts: 'marketSignals',
  supply: 'marketSignals',
  demand: 'marketSignals',
  map: 'marketMap',
  crops: 'myCrops',
  simulation: 'simulation',
  whatif: 'simulation',
  reports: 'reports',
  report: 'reports',
  data: 'dataSources',
  help: 'help',
  learn: 'help',
  settings: 'settings',
}

const norm = (v: unknown) =>
  String(v ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\s\-_.,()'"]+/g, '')

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
type Params = Record<string, unknown>
const str = (v: unknown, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const result = (o: Record<string, unknown>) => JSON.stringify(o)

/** Gives React Router time to commit a navigation; the tool then reports the router's real path. */
const settle = () => new Promise<void>((r) => setTimeout(r, 60))

export function resolvePage(page: unknown): NavKey | null {
  const p = norm(page)
  if (!p) return null
  const direct = NAV_ITEMS.find((n) => norm(n.key) === p || norm(n.path) === p || norm(n.path.slice(1)) === p)
  if (direct) return direct.key
  const syn = Object.entries(PAGE_SYNONYMS).find(([k]) => p.includes(k))
  // Only pages that exist in this build.
  return syn && NAV_ITEMS.some((n) => n.key === syn[1]) ? syn[1] : null
}

export function useAssistantTools(lang: string) {
  const navigate = useNavigate()
  const loc = useLocation()
  const { crops, regions, setLocation, location } = useMarket()
  // Tools are called asynchronously by the agent; read the latest route and location through refs.
  const live = useRef({ loc, location })
  useLayoutEffect(() => {
    live.current = { loc, location }
  }, [loc, location])

  const callData = useCallback(
    async (name: string, params: Params) => {
      try {
        const out = await api.assistantTool(name, { ...params, lang })
        return result(out)
      } catch (e) {
        const info = describeError(e)
        return result({ ok: false, code: info.code ?? 'request_failed', message: info.serverMessage ?? 'The AgriSense server did not answer.' })
      }
    },
    [lang],
  )

  const go = useCallback(
    async (path: string, search: URLSearchParams | null, what: string) => {
      const qs = search && [...search.keys()].length ? `?${search.toString()}` : ''
      navigate(`${path}${qs}`)
      await settle()
      const now = live.current.loc.pathname
      return now === path
        ? result({ ok: true, done: what, page: path })
        : result({ ok: false, message: `Navigation did not complete (still on ${now}).` })
    },
    [navigate],
  )

  const findCrop = useCallback(
    async (raw: unknown): Promise<{ id: string; name: string } | null> => {
      const q = norm(raw)
      if (!q) return null
      const hit = crops.find((c) => norm(c.id) === q || Object.values(c.names).some((n) => norm(n) === q) || c.aliases.some((a) => norm(a) === q))
      if (hit) return { id: hit.id, name: hit.names.en ?? hit.id }
      // Fall back to the server's crop matcher (handles spelling variants in every language).
      try {
        const out = (await api.assistantTool('get_crop_information', { crop: str(raw), lang })) as { ok?: boolean; crop_id?: string; crop_en?: string }
        return out.ok && out.crop_id ? { id: out.crop_id, name: out.crop_en ?? out.crop_id } : null
      } catch {
        return null
      }
    },
    [crops, lang],
  )

  const findState = useCallback(
    (raw: unknown) => {
      const q = norm(raw)
      if (!q) return null
      return regions.find((r) => norm(r.code) === q || norm(r.name) === q || r.aliases.some((a) => norm(a) === q)) ?? null
    },
    [regions],
  )

  const findMandi = useCallback(async (p: Params) => {
    const name = str(p.market)
    if (!name) return { error: 'Say which mandi.' }
    const st = p.state ? findState(p.state) : null
    const { mandis } = await api.mandis({ q: name, state_code: st?.code ?? undefined, district: str(p.district) || undefined, limit: 8 })
    const exact = mandis.filter((m) => norm(m.name) === norm(name))
    const pick = exact.length === 1 ? exact[0] : mandis.length === 1 ? mandis[0] : null
    if (pick) return { mandi: pick }
    if (!mandis.length) return { error: `No mandi called '${name}' in the stored records.` }
    return { candidates: mandis.map((m) => ({ market: m.name, district: m.district, state: m.state })) }
  }, [findState])

  const nav = useMemo(
    () => ({
      navigate_to_page: async (p: Params) => {
        const key = resolvePage(p.page)
        if (!key) return result({ ok: false, message: 'Unknown page.', pages: NAV_ITEMS.map((n) => n.key) })
        const item = NAV_ITEMS.find((n) => n.key === key)!
        return go(item.path, null, `opened ${key}`)
      },
      select_crop: async (p: Params) => {
        const crop = await findCrop(p.crop)
        if (!crop) return result({ ok: false, code: 'unknown_crop', message: `No crop called '${str(p.crop)}' in AgriSense.` })
        const path = CROP_PAGES.has(live.current.loc.pathname) ? live.current.loc.pathname : '/mandi-prices'
        const search = new URLSearchParams(path === live.current.loc.pathname ? live.current.loc.search : '')
        search.set('crop', crop.id)
        return go(path, search, `selected crop ${crop.name}`)
      },
      select_state: async (p: Params) => {
        const st = findState(p.state)
        if (!st) return result({ ok: false, code: 'unknown_state', message: `'${str(p.state)}' is not a State or UT in AgriSense.` })
        setLocation({ state_code: st.code, district: null, market_key: null, market_name: null })
        await settle()
        return result({ ok: true, done: `area set to ${st.name}`, mandis_in_directory: st.markets })
      },
      select_district: async (p: Params) => {
        const st = p.state ? findState(p.state) : regions.find((r) => r.code === live.current.location.state_code)
        if (!st) return result({ ok: false, message: 'Choose the State first (or say the State with the district).' })
        const { districts } = await api.districts(st.code)
        const want = norm(p.district)
        const d = districts.find((x) => norm(x.name) === want) ?? districts.find((x) => want && norm(x.name).includes(want))
        if (!d) return result({ ok: false, code: 'unknown_district', message: `No reporting district '${str(p.district)}' in ${st.name}.`, districts: districts.map((x) => x.name).slice(0, 40) })
        setLocation({ state_code: st.code, district: d.name, market_key: null, market_name: null })
        await settle()
        return result({ ok: true, done: `area set to ${d.name}, ${st.name}` })
      },
      select_market: async (p: Params) => {
        const r = await findMandi(p)
        if (!('mandi' in r) || !r.mandi) return result({ ok: false, ...r })
        const m = r.mandi
        setLocation({ state_code: m.state_code, district: m.district, market_key: m.key, market_name: m.name })
        await settle()
        return result({ ok: true, done: `mandi set to ${m.name}, ${m.district}, ${m.state}` })
      },
      set_date_range: async (p: Params) => {
        const to = str(p.date_to, 10) || str(p.date, 10)
        if (!DATE_RE.test(to)) return result({ ok: false, message: 'Give the date as YYYY-MM-DD.' })
        const search = new URLSearchParams(live.current.loc.pathname === '/mandi-prices' ? live.current.loc.search : '')
        search.set('on', to)
        const out = await go('/mandi-prices', search, `showing mandi prices on or before ${to}`)
        return p.date_from
          ? JSON.stringify({ ...JSON.parse(out), note: 'The Mandi Prices page shows one day at a time. For a range, use get_market_prices with date_from and date_to.' })
          : out
      },
      open_help_section: async (p: Params) => {
        const topic = str(p.topic, 20)
        const search = new URLSearchParams()
        if ((HELP_TOPICS as readonly string[]).includes(topic)) search.set('topic', topic)
        return go('/help', search, `opened help${search.has('topic') ? ` section ${topic}` : ''}`)
      },
      show_price_chart: async (p: Params) => {
        const crop = await findCrop(p.crop)
        if (!crop) return result({ ok: false, code: 'unknown_crop', message: `No crop called '${str(p.crop)}' in AgriSense.` })
        const search = new URLSearchParams({ crop: crop.id })
        if (p.market) {
          const r = await findMandi(p)
          if (!('mandi' in r) || !r.mandi) return result({ ok: false, ...r })
          search.set('market', r.mandi.key)
          if (r.mandi.state_code) search.set('state', r.mandi.state_code)
          search.set('district', r.mandi.district)
        }
        search.set('compare', '1') // preselects the mandis so their price chart is drawn
        return go('/mandi-prices', search, `showing ${crop.name} price chart`)
      },
      show_forecast: async (p: Params) => {
        const crop = await findCrop(p.crop)
        if (!crop) return result({ ok: false, code: 'unknown_crop', message: `No crop called '${str(p.crop)}' in AgriSense.` })
        const search = new URLSearchParams({ crop: crop.id })
        if (p.market) {
          const r = await findMandi(p)
          if (!('mandi' in r) || !r.mandi) return result({ ok: false, ...r })
          setLocation({ state_code: r.mandi.state_code, district: r.mandi.district, market_key: null, market_name: null })
          search.set('market', r.mandi.key)
        }
        return go('/price-prediction', search, `showing ${crop.name} forecast`)
      },
    }),
    [findCrop, findMandi, findState, go, regions, setLocation],
  )

  return useMemo(() => {
    const tools: Record<string, (p: Params) => Promise<string>> = { ...nav }
    for (const name of DATA_TOOLS) tools[name] = (p: Params) => callData(name, p ?? {})
    return tools
  }, [nav, callData])
}

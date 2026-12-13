import {
  Database,
  FileText,
  FlaskConical,
  GraduationCap,
  Home,
  IndianRupee,
  LineChart,
  Map as MapIcon,
  Settings,
  Siren,
  Sprout,
  Store,
  type LucideIcon,
} from 'lucide-react'
import { env } from '@/config/env'

/**
 * Single source of truth for the app's pages: drives the sidebar, mobile nav,
 * router and page headers. Text comes from `nav.items.<key>` in the locale files.
 */
export type NavKey =
  | 'home'
  | 'mandiPrices'
  | 'bestMarket'
  | 'pricePrediction'
  | 'marketSignals'
  | 'marketMap'
  | 'myCrops'
  | 'simulation'
  | 'reports'
  | 'dataSources'
  | 'help'
  | 'settings'

export interface NavItem {
  key: NavKey
  path: string
  icon: LucideIcon
  group: 'main' | 'farming' | 'info' | 'settings'
  /** Shown in the phone's bottom bar (keep to 4). */
  mobilePrimary?: boolean
}

const ALL_NAV_ITEMS: NavItem[] = [
  // Every page works on the same pan-India mandi records (official data.gov.in / Agmarknet, or imported CSV).
  { key: 'home', path: '/', icon: Home, group: 'main', mobilePrimary: true },
  { key: 'mandiPrices', path: '/mandi-prices', icon: IndianRupee, group: 'main', mobilePrimary: true },
  { key: 'bestMarket', path: '/best-market', icon: Store, group: 'main', mobilePrimary: true },
  { key: 'pricePrediction', path: '/price-prediction', icon: LineChart, group: 'main' },
  { key: 'marketSignals', path: '/market-signals', icon: Siren, group: 'main', mobilePrimary: true },
  { key: 'marketMap', path: '/market-map', icon: MapIcon, group: 'main' },
  { key: 'myCrops', path: '/my-crops', icon: Sprout, group: 'farming' },
  { key: 'simulation', path: '/what-if', icon: FlaskConical, group: 'farming' },
  { key: 'reports', path: '/reports', icon: FileText, group: 'info' },
  { key: 'dataSources', path: '/data-sources', icon: Database, group: 'info' },
  { key: 'help', path: '/help', icon: GraduationCap, group: 'info' },
  { key: 'settings', path: '/settings', icon: Settings, group: 'settings' },
]

/** Pages in this build: a build can leave pages out with VITE_HIDE_PAGES (they then have no menu entry and no route). */
export const NAV_ITEMS: NavItem[] = ALL_NAV_ITEMS.filter((i) => !env.hiddenPages.has(i.key))

/** Older URLs keep working: pages that were merged into the pan-India pages redirect there. */
const ALL_LEGACY_REDIRECTS: Record<string, string> = {
  '/market-prices': '/mandi-prices',
  '/market-intelligence': '/mandi-prices',
  '/supply-demand': '/market-signals',
  '/alerts': '/market-signals',
  '/advanced': '/price-prediction',
  '/forecasting': '/price-prediction',
  '/recommendations': '/best-market',
  '/simulator': '/what-if',
  '/data': '/data-sources',
  '/data-management': '/data-sources',
}

export const LEGACY_REDIRECTS: Record<string, string> = Object.fromEntries(
  Object.entries(ALL_LEGACY_REDIRECTS).filter(([, to]) => NAV_ITEMS.some((i) => i.path === to)),
)

export const NAV_GROUPS: NavItem['group'][] = ['main', 'farming', 'info', 'settings']

export function findNavItem(key: NavKey): NavItem {
  const item = NAV_ITEMS.find((n) => n.key === key)
  if (!item) throw new Error(`Unknown nav item: ${key}`)
  return item
}

export function matchNavItem(pathname: string): NavItem | undefined {
  return NAV_ITEMS.find((i) => (i.path === '/' ? pathname === '/' : pathname.startsWith(i.path)))
}

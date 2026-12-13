import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import en from '@/locales/en.json'

/**
 * Central i18n setup. All UI text lives in src/locales/{en,kn,hi,mr,te,ta,ml}.json — components
 * call `t('some.key')` and never hard-code strings. Switching language re-renders
 * every component using `useTranslation()` instantly, without a page reload.
 */
export const SUPPORTED_LANGUAGES = ['en', 'kn', 'hi', 'mr', 'te', 'ta', 'ml'] as const
export type Language = (typeof SUPPORTED_LANGUAGES)[number]
export const LANGUAGE_STORAGE_KEY = 'agri-intelligence.language'

/**
 * English is built in; the other languages are separate files, downloaded only when chosen
 * (each is about 100 KB, so loading all seven slowed every first visit).
 */
const LOADERS: Record<Exclude<Language, 'en'>, () => Promise<{ default: typeof en }>> = {
  kn: () => import('@/locales/kn.json'),
  hi: () => import('@/locales/hi.json'),
  mr: () => import('@/locales/mr.json'),
  te: () => import('@/locales/te.json'),
  ta: () => import('@/locales/ta.json'),
  ml: () => import('@/locales/ml.json'),
}

/** Makes sure a language's text is available (downloads it the first time). */
export async function loadLanguage(lng: Language): Promise<void> {
  if (lng === 'en' || i18n.hasResourceBundle(lng, 'translation')) return
  const m = await LOADERS[lng]()
  i18n.addResourceBundle(lng, 'translation', m.default, true, true)
}

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value)
}

/** Saved choice → otherwise English. (Read on every app start = persistence after refresh.) */
export function detectInitialLanguage(): Language {
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (isLanguage(saved)) return saved
  } catch {
    // localStorage unavailable (private mode) — fall through to default.
  }
  return 'en'
}

/** Each language's own name, written in its own script (used by the language menu). */
export const LANGUAGE_NATIVE_NAMES: Record<Language, string> = {
  en: 'English',
  kn: 'ಕನ್ನಡ',
  hi: 'हिन्दी',
  mr: 'मराठी',
  te: 'తెలుగు',
  ta: 'தமிழ்',
  ml: 'മലയാളം',
}

function applyDocumentLanguage(lng: string) {
  if (typeof document !== 'undefined') document.documentElement.lang = lng
}

export async function setLanguage(lng: Language) {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, lng)
  } catch {
    // ignore storage failures; the switch still works for this session
  }
  await loadLanguage(lng)
  await i18n.changeLanguage(lng)
}

i18n.on('languageChanged', applyDocumentLanguage)

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: 'en',
  fallbackLng: 'en',
  supportedLngs: SUPPORTED_LANGUAGES,
  interpolation: { escapeValue: false }, // React already escapes output
  returnNull: false,
  initAsync: false, // English is bundled, so initialise synchronously
})
applyDocumentLanguage(i18n.language)

/** The saved language, loaded before the app first draws so the page does not flash in English. */
export async function startLanguage(): Promise<void> {
  const lng = detectInitialLanguage()
  if (lng === 'en') return
  try {
    await loadLanguage(lng)
    await i18n.changeLanguage(lng)
  } catch {
    // offline or the file failed to load: stay in English
  }
}

export default i18n

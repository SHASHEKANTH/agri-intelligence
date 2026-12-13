import { describe, expect, it } from 'vitest'
import i18n, { LANGUAGE_STORAGE_KEY, setLanguage, startLanguage } from '@/i18n'
import kn from '@/locales/kn.json'
import ta from '@/locales/ta.json'

describe('languages are downloaded when chosen', () => {
  it('loads a language the first time it is picked, then shows its text', async () => {
    i18n.removeResourceBundle('kn', 'translation')
    expect(i18n.hasResourceBundle('kn', 'translation')).toBe(false)
    await setLanguage('kn')
    expect(i18n.language).toBe('kn')
    expect(i18n.t('nav.items.home.label')).toBe(kn.nav.items.home.label)
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('kn')
  })

  it('starts in the saved language before the app draws', async () => {
    i18n.removeResourceBundle('ta', 'translation')
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'ta')
    await startLanguage()
    expect(i18n.language).toBe('ta')
    expect(i18n.t('nav.items.home.label')).toBe(ta.nav.items.home.label)
  })
})

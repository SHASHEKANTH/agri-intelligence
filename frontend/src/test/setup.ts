import '@testing-library/jest-dom/vitest'
import { afterEach, beforeAll, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import i18n, { loadLanguage, SUPPORTED_LANGUAGES } from '@/i18n'

// The app downloads a language when it is chosen; tests switch freely, so have them all ready.
beforeAll(async () => {
  await Promise.all(SUPPORTED_LANGUAGES.map((l) => loadLanguage(l)))
})

// Every test starts in English with empty storage.
beforeEach(async () => {
  window.localStorage.clear()
  await i18n.changeLanguage('en')
})
afterEach(() => cleanup())

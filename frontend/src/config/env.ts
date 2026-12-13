/**
 * Centralised access to build-time environment variables.
 * Only VITE_* variables are exposed to the browser — never put secrets here.
 */
export const env = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/+$/, '') ||
    'http://localhost:8000/api/v1',
  /** Page keys left out of this build (VITE_HIDE_PAGES, comma-separated), e.g. "simulation" for the public site. */
  hiddenPages: new Set(
    String(import.meta.env.VITE_HIDE_PAGES ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ),
} as const

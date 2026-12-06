// The supported locales: nuxt.config.ts (i18n.locales and the per-locale route
// rules), i18n.config.ts (the fallback), the language switchers and
// tests/i18n.test.ts read this list. Spanish comes first and is the default and
// fallback locale.
//
// Adding a locale takes more than an entry here:
// - its message file in i18n/locales/ (`file`) with every key, including
//   `locales.<code>` for every locale (`nameKey`);
// - its Nuxt UI locale (`@nuxt/ui/locale`) in the `nuxtUiLocales` maps of
//   app/app.vue and app/error.vue, or Nuxt UI's own strings stay in Spanish;
// - a flag SVG in app/assets/icons for `flag` (i-recuento-flag-<name>), or the
//   flag renders blank (icons are never fetched from the Iconify API).
export const LOCALE_DEFINITIONS = [
  {
    code: 'es',
    language: 'es-ES',
    file: 'es.json',
    // Native name, for @nuxtjs/i18n; the switchers show `nameKey` translated.
    name: 'Español',
    nameKey: 'locales.es',
    flag: 'i-recuento-flag-es',
  },
  {
    code: 'en',
    language: 'en-GB',
    file: 'en.json',
    name: 'English',
    nameKey: 'locales.en',
    flag: 'i-recuento-flag-gb',
  },
] as const

export type LocaleDefinition = (typeof LOCALE_DEFINITIONS)[number]
export type SupportedLocaleCode = LocaleDefinition['code']

export const DEFAULT_LOCALE_CODE = 'es' satisfies SupportedLocaleCode

export const SUPPORTED_LOCALE_CODES: readonly SupportedLocaleCode[] = LOCALE_DEFINITIONS.map(
  (locale) => locale.code
)

/** Locales served under a path prefix (`prefix_except_default`). */
export const PREFIXED_LOCALE_CODES: readonly SupportedLocaleCode[] = SUPPORTED_LOCALE_CODES.filter(
  (code) => code !== DEFAULT_LOCALE_CODE
)

const DEFAULT_LOCALE_DEFINITION = LOCALE_DEFINITIONS.find(
  (locale) => locale.code === DEFAULT_LOCALE_CODE
)!

/** The definition for `code`, or the default locale's for an unknown code. */
export function getLocaleDefinition(code: string | undefined): LocaleDefinition {
  return LOCALE_DEFINITIONS.find((locale) => locale.code === code) ?? DEFAULT_LOCALE_DEFINITION
}

/** A route path in every locale: `/local` and `/en/local`. */
export function localizedPaths(path: string): string[] {
  return [path, ...PREFIXED_LOCALE_CODES.map((code) => `/${code}${path}`)]
}

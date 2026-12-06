import { DEFAULT_LOCALE_CODE } from './shared/constants/locales'

export default defineI18nConfig(() => ({
  legacy: false,
  fallbackLocale: DEFAULT_LOCALE_CODE,
}))

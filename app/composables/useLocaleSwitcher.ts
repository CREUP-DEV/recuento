import type { DropdownMenuItem } from '@nuxt/ui'
import { getLocaleDefinition, LOCALE_DEFINITIONS } from '~~/shared/constants/locales'

/** Items and current flag for the language switchers (public header, admin layout). */
export function useLocaleSwitcher() {
  const { t, locale, setLocale } = useI18n()

  const localeItems = computed<DropdownMenuItem[]>(() =>
    LOCALE_DEFINITIONS.map((definition) => ({
      label: t(definition.nameKey),
      icon: definition.flag,
      onSelect: () => setLocale(definition.code),
    }))
  )

  const currentLocaleFlag = computed(() => getLocaleDefinition(locale.value).flag)

  return { localeItems, currentLocaleFlag }
}

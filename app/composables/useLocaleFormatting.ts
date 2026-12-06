import { formatLocaleDate, formatLocaleDateRange, type LocaleDateStyle } from '@/utils/localeDates'

export function useLocaleFormatting() {
  const { localeProperties } = useI18n()

  function bcp47() {
    return localeProperties.value.language ?? localeProperties.value.code
  }

  function formatDate(dateStr: string) {
    return formatLocaleDate(bcp47(), dateStr, 'long')
  }

  function formatDateShort(dateStr: string) {
    return formatLocaleDate(bcp47(), dateStr, 'short')
  }

  function formatDateTime(dateStr: string) {
    return formatLocaleDate(bcp47(), dateStr, 'dateTime')
  }

  function formatDateTimeShort(dateStr: string) {
    return formatLocaleDate(bcp47(), dateStr, 'dateTimeShort')
  }

  function formatDateRange(
    start: string | null | undefined,
    end: string | null | undefined,
    style: LocaleDateStyle = 'long'
  ) {
    return formatLocaleDateRange(bcp47(), start, end, style)
  }

  function formatNumber(num: number) {
    return new Intl.NumberFormat(bcp47()).format(num)
  }

  return {
    languageTag: bcp47,
    formatDate,
    formatDateShort,
    formatDateTime,
    formatDateTimeShort,
    formatDateRange,
    formatNumber,
  }
}

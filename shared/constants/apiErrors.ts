// Stable, language-neutral API error keys. The server sends one as
// `data.messageKey` (server/utils/apiErrors.ts) and the client translates it
// from `apiErrors.<key>` in i18n/locales/*.json
// (app/composables/useApiErrorMessage.ts).
export const API_ERROR_KEYS = [
  'accessAlreadyExists',
  'accessNotFound',
  'accessUpdateFailed',
  'adminAccessEnvProtected',
  'adminAccessLastActive',
  'bannerInvalidFile',
  'bannerInvalidImageDimensions',
  'bannerInvalidRasterDimensions',
  'bannerInvalidRasterFrames',
  'bannerInvalidRasterPixels',
  'bannerMissingFile',
  'bannerNotFound',
  'bannerSaveFailed',
  'bannerTooLarge',
  'bannerUnsupportedFormat',
  'duplicateAccessShortcut',
  'duplicateRecord',
  'eventCreateFailed',
  'eventHasOpenVote',
  'eventNotFound',
  'eventSlugTaken',
  'forbidden',
  'invalidBannerPath',
  'invalidColor',
  'invalidDateFormat',
  'invalidDateRange',
  'invalidOptionSet',
  'invalidRequestBody',
  'invalidRequestOrigin',
  'invalidSlug',
  'missingUpdateFields',
  'notFound',
  'optionChangeWhileOpen',
  'optionCountChanged',
  'optionNotFound',
  'requiredEventId',
  'requiredId',
  'requiredIds',
  'requiredShortcutSingleCharacter',
  'slugGenerationFailed',
  'unauthorized',
  'voteAlreadyClosed',
  'voteAlreadyOpen',
  'voteCreateFailed',
  'voteHiddenOpenBlocked',
  'voteMissingOptions',
  'voteNoWinningOption',
  'voteNotFound',
  'voteNotOpenOrOptionMissing',
  'voteOpenBlockedByHiddenEvent',
  'voteOpenBlockedByHiddenVote',
  'voteOpenConflict',
  'voteResultRecorded',
  'voteResultSettingsLocked',
  'voteSlugTaken',
] as const

export type ApiErrorKey = (typeof API_ERROR_KEYS)[number]

const API_ERROR_KEY_SET: ReadonlySet<string> = new Set(API_ERROR_KEYS)

export function isApiErrorKey(value: unknown): value is ApiErrorKey {
  return typeof value === 'string' && API_ERROR_KEY_SET.has(value)
}

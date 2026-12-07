<script setup lang="ts">
import type { AdminPanelVote, AdminVoteDto } from '~~/shared/types/api'

type VoteSettingsPatch = Partial<
  Pick<AdminPanelVote, 'slug' | 'minimumVotes' | 'maxWinners' | 'confettiEnabled'>
>

// The settings accordion of a vote in setup: slug, minimum votes, max winners
// and confetti, each saved on its own. The panel sends the PATCH (`save`,
// resolving to the stored vote or null) and owns `open`: this component is
// unmounted as soon as the vote opens, and a save that finishes after that
// must still reach the page.
const props = defineProps<{
  vote: AdminPanelVote
  save: (fields: VoteSettingsPatch, successToast: boolean) => Promise<AdminVoteDto | null>
}>()

const open = defineModel<boolean>('open', { required: true })

const { t } = useI18n()

const settingsMinimumVotes = ref<string>(
  props.vote.minimumVotes !== null ? String(props.vote.minimumVotes) : ''
)
const settingsMaxWinners = ref<string>(
  props.vote.maxWinners !== null ? String(props.vote.maxWinners) : ''
)
const settingsSlug = ref(props.vote.slug)
const confettiToggle = ref(props.vote.confettiEnabled)

watch(
  () => props.vote.minimumVotes,
  (val) => {
    settingsMinimumVotes.value = val !== null ? String(val) : ''
  }
)
watch(
  () => props.vote.maxWinners,
  (val) => {
    settingsMaxWinners.value = val !== null ? String(val) : ''
  }
)
watch(
  () => props.vote.confettiEnabled,
  (val) => {
    confettiToggle.value = val
  }
)
watch(
  () => props.vote.slug,
  (val) => {
    settingsSlug.value = val
  }
)

async function updateConfettiSetting(value: boolean) {
  if (!(await props.save({ confettiEnabled: value }, false))) confettiToggle.value = !value
}

async function updateVoteSettings(field: 'minimumVotes' | 'maxWinners', rawValue: string | number) {
  const str = String(rawValue)
  const parsed = str.trim() === '' ? null : parseInt(str, 10)
  if (parsed !== null && (Number.isNaN(parsed) || parsed < 1)) return
  const currentVal = field === 'minimumVotes' ? props.vote.minimumVotes : props.vote.maxWinners
  if (parsed === currentVal) return
  await props.save(
    field === 'minimumVotes' ? { minimumVotes: parsed } : { maxWinners: parsed },
    true
  )
}

async function updateVoteSlug() {
  const slug = settingsSlug.value.trim()
  if (!slug || slug === props.vote.slug) return
  const saved = await props.save({ slug }, true)
  settingsSlug.value = saved ? saved.slug : props.vote.slug
}
</script>

<template>
  <div class="border-default rounded-lg border">
    <button
      type="button"
      class="flex w-full items-center justify-between px-4 py-3 text-left"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="text-muted text-sm font-semibold tracking-wide uppercase">
        {{ t('admin.voteSettings') }}
      </span>
      <UIcon
        name="i-tabler-chevron-down"
        class="text-muted size-4 shrink-0 transition-transform duration-200"
        :class="open ? 'rotate-180' : ''"
      />
    </button>
    <div
      class="grid transition-[grid-template-rows] duration-300 ease-in-out"
      :class="open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'"
    >
      <div class="overflow-hidden">
        <div class="px-4 pb-4" :class="vote.open ? 'pointer-events-none opacity-60' : ''">
          <div class="mb-4 flex flex-col gap-1">
            <label class="text-muted text-sm font-medium" :for="`setting-slug-${vote.id}`">
              {{ t('admin.slug') }}
            </label>
            <UInput
              :id="`setting-slug-${vote.id}`"
              v-model="settingsSlug"
              size="sm"
              class="font-mono"
              :placeholder="t('admin.slugPlaceholder')"
              @blur="updateVoteSlug"
              @keydown.enter.prevent="updateVoteSlug"
            />
          </div>
          <div class="flex flex-wrap gap-4">
            <div class="flex min-w-40 flex-1 flex-col gap-1">
              <label class="text-muted text-sm font-medium" for="setting-min-votes">
                {{ t('admin.minimumVotes') }}
              </label>
              <UInput
                id="setting-min-votes"
                v-model="settingsMinimumVotes"
                type="number"
                inputmode="numeric"
                min="1"
                size="sm"
                :placeholder="t('admin.minimumVotesPlaceholder')"
                @blur="updateVoteSettings('minimumVotes', settingsMinimumVotes)"
                @keydown.enter.prevent="updateVoteSettings('minimumVotes', settingsMinimumVotes)"
              />
              <p class="text-muted text-xs">{{ t('admin.minimumVotesHelp') }}</p>
            </div>
            <div class="flex min-w-40 flex-1 flex-col gap-1">
              <label class="text-muted text-sm font-medium" for="setting-max-winners">
                {{ t('admin.maxWinners') }}
              </label>
              <UInput
                id="setting-max-winners"
                v-model="settingsMaxWinners"
                type="number"
                inputmode="numeric"
                min="1"
                size="sm"
                :placeholder="t('admin.maxWinnersPlaceholder')"
                @blur="updateVoteSettings('maxWinners', settingsMaxWinners)"
                @keydown.enter.prevent="updateVoteSettings('maxWinners', settingsMaxWinners)"
              />
              <p class="text-muted text-xs">{{ t('admin.maxWinnersHelp') }}</p>
            </div>
          </div>
          <p class="text-muted mt-3 text-xs">{{ t('admin.canWinHelp') }}</p>
          <div class="border-default mt-3 flex items-center gap-3 border-t pt-3">
            <USwitch
              v-model="confettiToggle"
              :aria-label="t('admin.confettiEnabled')"
              @update:model-value="updateConfettiSetting"
            />
            <div>
              <p class="text-sm font-medium">{{ t('admin.confettiEnabled') }}</p>
              <p class="text-muted text-xs">{{ t('admin.confettiEnabledHelp') }}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

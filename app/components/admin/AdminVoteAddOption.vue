<script setup lang="ts">
import { SUGGESTED_OPTION_LABEL_KEYS } from '~~/shared/constants/voteOptions'
import { getOptionSuggestionLabels } from '~~/shared/utils/votePresentation'

// New option input plus the suggested labels for the next option. `add` sends
// the request and resolves true once the option is stored, which clears the input.
const props = defineProps<{
  optionCount: number
  disabled: boolean
  add: (label: string) => Promise<boolean>
}>()

const { t } = useI18n()

const newOptionLabel = ref('')
const suggestedOptionLabels = computed(() =>
  getOptionSuggestionLabels(t, SUGGESTED_OPTION_LABEL_KEYS[props.optionCount])
)

async function addOptionWithLabel(label: string) {
  if (await props.add(label)) newOptionLabel.value = ''
}

async function submitAddOption() {
  await addOptionWithLabel(newOptionLabel.value)
}
</script>

<template>
  <div class="pt-2">
    <div class="flex items-center gap-2">
      <UInput
        v-model="newOptionLabel"
        :placeholder="t('admin.optionPlaceholder')"
        size="sm"
        class="flex-1"
        :disabled="disabled"
        @keydown.enter.prevent="submitAddOption"
      />
      <UButton
        icon="i-tabler-plus"
        variant="subtle"
        size="sm"
        :disabled="disabled || !newOptionLabel.trim()"
        @click="submitAddOption"
      >
        {{ t('admin.addOption') }}
      </UButton>
    </div>

    <div v-if="suggestedOptionLabels.length > 0" class="mt-3 space-y-2">
      <p class="text-muted text-xs font-medium">{{ t('voteOptions.suggestionLabel') }}</p>

      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="label in suggestedOptionLabels"
          :key="label"
          size="xs"
          variant="soft"
          color="neutral"
          :disabled="disabled"
          @click="
            () => {
              void addOptionWithLabel(label)
            }
          "
        >
          {{ label }}
        </UButton>
      </div>
    </div>
  </div>
</template>

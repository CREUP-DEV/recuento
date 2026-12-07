<script setup lang="ts">
import type { AdminPanelVote } from '~~/shared/types/api'

// Read-only summary of a vote's settings, once it has left the setup phase.
const open = defineModel<boolean>('open', { required: true })

defineProps<{
  vote: Pick<AdminPanelVote, 'minimumVotes' | 'maxWinners' | 'confettiEnabled'>
}>()

const { t } = useI18n()
</script>

<template>
  <UModal v-model:open="open" :title="t('admin.voteSettings')">
    <template #content>
      <div class="p-6">
        <h3 class="text-lg font-semibold">{{ t('admin.voteSettings') }}</h3>
        <dl class="mt-4 space-y-3">
          <div class="flex justify-between gap-4">
            <dt class="text-muted">{{ t('admin.minimumVotes') }}</dt>
            <dd class="font-medium">
              {{ vote.minimumVotes ?? t('admin.minimumVotesPlaceholder') }}
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted">{{ t('admin.maxWinners') }}</dt>
            <dd class="font-medium">
              {{ vote.maxWinners ?? t('admin.maxWinnersPlaceholder') }}
            </dd>
          </div>
          <div class="flex justify-between gap-4">
            <dt class="text-muted">{{ t('admin.confettiEnabled') }}</dt>
            <dd class="font-medium">
              {{ vote.confettiEnabled ? t('common.yes') : t('common.no') }}
            </dd>
          </div>
        </dl>
        <div class="mt-6 flex justify-end">
          <UButton color="neutral" variant="subtle" @click="open = false">
            {{ t('admin.close') }}
          </UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import { getOptionDisplayColor } from '~~/shared/utils/votePresentation'
import { orderVoteOptionsForDisplay, roundVotePercentages } from '@/utils/votePercentages'

// The projector's chart: one row per option (label, bar, figures) with sizes
// derived from the viewport and the number of rows, so ten options still fit
// on one screen. The public page keeps VoteChart.
const props = defineProps<{
  options: Array<{
    id: string
    label: string
    color: string | null
    count: number
    canWin?: boolean
    thresholdReached?: boolean
  }>
  winnerIds?: string[]
  isOpen?: boolean
}>()

const { t } = useI18n()
const { formatNumber } = useLocaleFormatting()

const rows = computed(() => orderVoteOptionsForDisplay(props.options, props.isOpen))
const total = computed(() => props.options.reduce((sum, o) => sum + o.count, 0))
const percentages = computed(() => roundVotePercentages(rows.value.map((o) => o.count)))

function isWinner(id: string) {
  return props.winnerIds?.includes(id) ?? false
}
</script>

<template>
  <TransitionGroup
    tag="ol"
    name="projector-row"
    class="projector-chart"
    :style="{ '--rows': Math.max(rows.length, 3) }"
    :aria-label="t('accessibility.voteChart')"
  >
    <li v-for="(option, index) in rows" :key="option.id" class="projector-row">
      <span class="projector-label">
        <span class="truncate" :class="{ 'text-muted': option.canWin === false }">
          {{ option.label }}
        </span>
        <UIcon
          v-if="isWinner(option.id)"
          name="i-tabler-trophy"
          class="text-warning projector-icon"
          :aria-label="t('accessibility.winner')"
        />
        <UIcon
          v-else-if="option.thresholdReached && option.canWin !== false"
          name="i-tabler-check"
          class="text-success projector-icon"
          :aria-label="t('accessibility.thresholdReached')"
        />
        <span v-if="option.canWin === false" class="sr-only">
          {{ t('votes.cannotWinLabel') }}
        </span>
      </span>
      <span class="projector-bar">
        <VoteBar
          :count="option.count"
          :total="total"
          :color="getOptionDisplayColor(option.color, index)"
          :threshold-reached="option.thresholdReached && option.canWin !== false"
          :is-winner="isWinner(option.id)"
          fluid
        />
      </span>
      <span class="projector-figures font-mono font-bold tabular-nums">
        {{ formatNumber(option.count) }}
        <span class="text-muted">· {{ percentages[index] }}%</span>
      </span>
    </li>
  </TransitionGroup>
</template>

<style scoped>
.projector-chart {
  /* Row height from the space left under the header, split by row count. */
  --row: clamp(2.5rem, calc(62dvh / var(--rows)), 8rem);
  display: flex;
  flex-direction: column;
  gap: calc(var(--row) * 0.18);
}

.projector-row {
  display: grid;
  grid-template-columns: minmax(0, 32%) minmax(0, 1fr) auto;
  align-items: center;
  column-gap: clamp(0.75rem, 2vw, 2.5rem);
  font-size: clamp(1rem, min(3.2vw, calc(var(--row) * 0.42)), 3.75rem);
  line-height: 1.15;
}

.projector-label {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 0.35em;
  font-weight: 600;
}

.projector-icon {
  width: 1em;
  height: 1em;
  flex-shrink: 0;
}

.projector-bar {
  display: block;
  height: calc(var(--row) * 0.7);
}

.projector-figures {
  white-space: nowrap;
  text-align: right;
}

/* Portrait phones and narrow windows: label and figures above the bar. */
@media (max-width: 640px) {
  .projector-row {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 0.35rem;
  }

  .projector-bar {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}

.projector-row-move {
  transition: transform 0.5s ease;
}
</style>

<script setup lang="ts">
import { mergeOptionsByVersion } from '~~/shared/utils/optionVersions'
import type {
  AdminEventDto,
  AdminPanelEvent,
  AdminPanelVote,
  AdminPanelVoteOption,
  AdminVoteDto,
  ApiResponse,
} from '~~/shared/types/api'
import type { ContentChangedEvent, VoteStatusChangeEvent } from '~~/shared/types/sseEvents'
import { useVoteEvents } from '@/composables/useVoteEvents'
import { toEventDateInput } from '@/utils/eventDates'
import { isNotFoundFetchError } from '@/utils/fetchErrors'
import { isReplayedVoteConnection } from '@/utils/voteEventBus'

definePageMeta({ layout: 'admin' })

const { t } = useI18n()
const toast = useToast()
const { getApiErrorDescription } = useApiErrorMessage()
const route = useRoute()
const localePath = useLocalePath()
const eventParam = route.params.id as string

// The transform runs inside useFetch before `eventData` exists, so it reads the
// last snapshot from here instead.
let lastEventData: AdminPanelEvent | undefined

const {
  data: eventData,
  error,
  status,
  refresh,
} = await useFetch<ApiResponse<AdminPanelEvent>>(`/api/admin/events/${eventParam}`, {
  transform: (response) => {
    const previous = lastEventData
    if (!previous || previous.id !== response.data.id) return response
    return {
      data: {
        ...response.data,
        votes: response.data.votes.map((vote) => ({
          ...vote,
          options: mergeOptionsByVersion(
            previous.votes.find((entry) => entry.id === vote.id)?.options,
            vote.options
          ),
        })),
      },
    }
  },
})
// A failed refresh (an SSE-triggered one, say) must not blank the page and
// unmount the vote panels with their counting history.
useLastGoodData(eventData)
watch(
  eventData,
  (value) => {
    if (value) lastEventData = value.data
  },
  { immediate: true, flush: 'sync' }
)
const ev = computed(() => eventData.value?.data)
const eventId = computed(() => ev.value?.id ?? eventParam)
const expandedVoteIds = ref<Set<string>>(new Set())
const allVotesExpanded = computed(() => {
  const votes = ev.value?.votes ?? []
  return votes.length > 0 && votes.every((vote) => expandedVoteIds.value.has(vote.id))
})

function scrollToAdminVote(voteId: string) {
  document
    .getElementById(`admin-vote-card-${voteId}`)
    ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function expandAndScrollToVote(voteId: string) {
  expandedVoteIds.value = new Set([...expandedVoteIds.value, voteId])
  await nextTick()
  setTimeout(() => scrollToAdminVote(voteId), 50)
}

async function expandAndScrollToOpenVote() {
  const openVote = ev.value?.votes.find((vote) => vote.open)
  if (openVote) await expandAndScrollToVote(openVote.id)
}

// Only a 404 means the event does not exist; any other failure gets an error
// state with a retry.
if (!ev.value && isNotFoundFetchError(error.value)) {
  throw createError({ status: 404, data: { messageKey: 'errors.eventNotFound' } })
}

onMounted(() => {
  void expandAndScrollToOpenVote()
})

function syncEditForm(data: Pick<AdminPanelEvent, 'name' | 'slug' | 'startDate' | 'endDate'>) {
  editForm.value.name = data.name
  editForm.value.slug = data.slug
  editForm.value.startDate = toEventDateInput(data.startDate)
  editForm.value.endDate = toEventDateInput(data.endDate)
}

// ─── Event editing ────────────────────────────────────────────────────────────

const editForm = ref({
  name: ev.value?.name ?? '',
  slug: ev.value?.slug ?? '',
  startDate: toEventDateInput(ev.value?.startDate),
  endDate: toEventDateInput(ev.value?.endDate),
})

watch(ev, (val, previous) => {
  // The first load after a failed one fills the still empty form.
  if (val && (!previous || !isFormDirty.value)) {
    syncEditForm(val)
  }
})

const isFormDirty = computed(() => {
  if (!ev.value) return false
  return (
    editForm.value.name !== ev.value.name ||
    editForm.value.slug !== ev.value.slug ||
    editForm.value.startDate !== toEventDateInput(ev.value.startDate) ||
    editForm.value.endDate !== toEventDateInput(ev.value.endDate)
  )
})

useEventListener('beforeunload', (e: BeforeUnloadEvent) => {
  if (isFormDirty.value) e.preventDefault()
})

async function updateEvent() {
  try {
    const { data } = await $fetch<ApiResponse<AdminEventDto>>(
      `/api/admin/events/${eventId.value}`,
      {
        method: 'PATCH',
        body: editForm.value,
      }
    )

    if (eventData.value?.data) {
      eventData.value = {
        data: {
          ...eventData.value.data,
          ...data,
        },
      }
    }

    syncEditForm(data)
    toast.add({ title: t('admin.toasts.eventUpdated'), color: 'success' })
  } catch (error) {
    toast.add({
      title: t('admin.toasts.eventUpdateError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  }
}

// ─── Banner upload ────────────────────────────────────────────────────────────

const bannerInput = ref<HTMLInputElement | null>(null)
const isUploadingBanner = ref(false)
const bannerPreview = ref<string | null>(null)

function onBannerFileSelected(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  bannerPreview.value = URL.createObjectURL(file)
  void uploadBanner(e)
}

async function uploadBanner(e: Event) {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) return

  isUploadingBanner.value = true
  const formData = new FormData()
  formData.append('file', file)

  try {
    await $fetch(`/api/admin/events/${eventId.value}/banner`, {
      method: 'POST',
      body: formData,
    })
    toast.add({ title: t('admin.toasts.bannerUploaded'), color: 'success' })
    bannerPreview.value = null
    await refresh()
  } catch (error) {
    bannerPreview.value = null
    toast.add({
      title: t('admin.toasts.bannerUploadError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    isUploadingBanner.value = false
    if (target) target.value = ''
  }
}

const isRemovingBanner = ref(false)

async function removeBanner() {
  isRemovingBanner.value = true
  try {
    await $fetch(`/api/admin/events/${eventId.value}`, {
      method: 'PATCH',
      body: { banner: null },
    })
    toast.add({ title: t('admin.toasts.bannerRemoved'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({
      title: t('admin.toasts.bannerUploadError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    isRemovingBanner.value = false
  }
}

// ─── Add vote ─────────────────────────────────────────────────────────────────

const newVoteName = ref('')
const isAddingVote = ref(false)
const showDeleteEventModal = ref(false)
const isDeletingEvent = ref(false)

async function addVote() {
  if (!newVoteName.value.trim()) return
  isAddingVote.value = true
  try {
    const { data } = await $fetch<ApiResponse<AdminVoteDto>>(
      `/api/admin/events/${eventId.value}/votes`,
      {
        method: 'POST',
        body: { name: newVoteName.value },
      }
    )
    toast.add({ title: t('admin.toasts.voteCreated'), color: 'success' })
    newVoteName.value = ''
    expandedVoteIds.value = new Set([data.id])
    await refresh()
    await nextTick()
    setTimeout(() => scrollToAdminVote(data.id), 50)
  } catch (error) {
    toast.add({
      title: t('admin.toasts.voteCreateError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    isAddingVote.value = false
  }
}

async function deleteEvent() {
  isDeletingEvent.value = true
  try {
    await $fetch(`/api/admin/events/${eventId.value}`, { method: 'DELETE' })
    toast.add({ title: t('admin.toasts.eventDeleted'), color: 'success' })
    await navigateTo(localePath('/admin/events'))
  } catch (error) {
    toast.add({
      title: t('admin.toasts.eventDeleteError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    isDeletingEvent.value = false
    showDeleteEventModal.value = false
  }
}

// ─── Targeted patch helpers (avoid full refresh for non-structural changes) ───

function patchVote(voteId: string, fields: Partial<AdminPanelVote>) {
  if (!eventData.value?.data) return
  eventData.value = {
    data: {
      ...eventData.value.data,
      votes: eventData.value.data.votes.map((v) => (v.id === voteId ? { ...v, ...fields } : v)),
    },
  }
}

function patchOption(voteId: string, optionId: string, fields: Partial<AdminPanelVoteOption>) {
  if (!eventData.value?.data) return
  eventData.value = {
    data: {
      ...eventData.value.data,
      votes: eventData.value.data.votes.map((v) =>
        v.id === voteId
          ? {
              ...v,
              options: v.options.map((o) => (o.id === optionId ? { ...o, ...fields } : o)),
            }
          : v
      ),
    },
  }
}

function toggleVotePanel(voteId: string) {
  const next = new Set(expandedVoteIds.value)
  if (next.has(voteId)) next.delete(voteId)
  else next.add(voteId)
  expandedVoteIds.value = next
}

function toggleAllVotePanels() {
  if (!ev.value?.votes.length) return
  expandedVoteIds.value = allVotesExpanded.value
    ? new Set()
    : new Set(ev.value.votes.map((vote) => vote.id))
}

// ─── SSE: refresh on external vote-status-change ──────────────────────────────

// Another event's changes leave this page as it is. Until the event has
// loaded (the route may hold its slug), every change reloads.
function isOtherEvent(changedEventId: string | undefined) {
  return Boolean(ev.value && changedEventId && changedEventId !== ev.value.id)
}

// Admins act on what they see, so reloads here are never spread.
const { isConnected: adminRealtimeConnected } = useVoteEvents({
  onEvent(type, payload) {
    if (type === 'connected') {
      // Every real connection, the first one included: counts and status
      // changes sent before the subscription or while the stream was down are
      // lost. A replay means the stream was already up when this page
      // mounted, and its own load is newer.
      if (!isReplayedVoteConnection(payload)) void refresh()
      return
    }
    if (type === 'vote-status-change') {
      const data = payload as Partial<VoteStatusChangeEvent>
      if (isOtherEvent(data.eventId)) return
      void refresh().then(() => {
        if ((!data.eventId || data.eventId === eventId.value) && data.open && data.voteId) {
          void expandAndScrollToVote(data.voteId)
        }
      })
      return
    }
    if (type === 'content-changed') {
      if (!isOtherEvent((payload as Partial<ContentChangedEvent>).eventId)) void refresh()
      return
    }
    if (type === 'vote-count-update') {
      const data = payload as { voteId?: string; options?: AdminPanelVoteOption[] }
      const current = eventData.value?.data
      if (!data.voteId || !Array.isArray(data.options) || !current) return
      if (!current.votes.some((entry) => entry.id === data.voteId)) return
      const incoming = data.options.map((option) => ({ ...option, shortcut: null }))
      // useFetch data is a shallowRef: replace it, a nested assignment would
      // not re-render. Snapshots can arrive out of order: keep newer counts.
      eventData.value = {
        data: {
          ...current,
          votes: current.votes.map((entry) =>
            entry.id === data.voteId
              ? { ...entry, options: mergeOptionsByVersion(entry.options, incoming) }
              : entry
          ),
        },
      }
    }
  },
})
const adminRealtimeStatus = computed(() =>
  adminRealtimeConnected.value ? t('admin.realtimeConnected') : t('admin.realtimeDisconnected')
)
</script>

<template>
  <div v-if="ev" class="animate-fade-slide-up space-y-8">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <NuxtLink
          :to="localePath('/admin/events')"
          class="text-muted hover:text-highlighted mb-2 inline-flex items-center gap-1 text-sm transition-colors"
        >
          <UIcon name="i-tabler-arrow-left" class="size-4" aria-hidden="true" />
          {{ t('admin.viewEvents') }}
        </NuxtLink>
        <h1 class="text-2xl font-bold">{{ ev.name }}</h1>
      </div>
      <UButton
        icon="i-tabler-trash"
        color="error"
        variant="subtle"
        @click="showDeleteEventModal = true"
      >
        {{ t('admin.deleteEvent') }}
      </UButton>
    </div>
    <div
      class="border-default bg-default inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm"
      aria-live="polite"
    >
      <span
        class="size-2 rounded-full"
        :class="adminRealtimeConnected ? 'bg-success' : 'bg-warning'"
        aria-hidden="true"
      />
      {{ adminRealtimeStatus }}
    </div>

    <!-- Event details card -->
    <div class="border-default bg-default rounded-xl border p-6 shadow-sm">
      <h2 class="mb-4 text-lg font-semibold">{{ t('admin.eventDetails') }}</h2>

      <!-- Banner -->
      <div class="mb-6">
        <div
          v-if="bannerPreview || ev.banner"
          class="bg-muted relative aspect-7/2 w-full overflow-hidden rounded-lg"
        >
          <img
            v-if="bannerPreview"
            :src="bannerPreview"
            :alt="t('admin.bannerPreviewAlt', { name: ev.name })"
            class="size-full object-cover opacity-70"
          />
          <!-- Plain img: banners are already 1400x400 WebP, and NuxtImg's SSR
               onerror handler is blocked by the CSP. -->
          <img
            v-else-if="ev.banner"
            :src="ev.banner"
            :alt="t('admin.bannerPreviewAlt', { name: ev.name })"
            class="size-full object-cover"
            width="1400"
            height="400"
          />
          <div
            v-if="isUploadingBanner"
            class="absolute inset-0 flex items-center justify-center bg-black/30"
          >
            <UIcon name="i-tabler-loader-2" class="size-8 animate-spin text-white" />
          </div>
        </div>
        <input
          ref="bannerInput"
          type="file"
          accept="image/*"
          class="hidden"
          aria-hidden="true"
          tabindex="-1"
          @change="onBannerFileSelected"
        />
        <div class="mt-3 flex gap-2">
          <UButton
            :icon="ev.banner ? 'i-tabler-refresh' : 'i-tabler-upload'"
            variant="subtle"
            :loading="isUploadingBanner"
            @click="bannerInput?.click()"
          >
            {{ ev.banner ? t('admin.changeBanner') : t('admin.uploadBanner') }}
          </UButton>
          <UButton
            v-if="ev.banner"
            icon="i-tabler-x"
            variant="ghost"
            color="error"
            :loading="isRemovingBanner"
            @click="removeBanner"
          >
            {{ t('admin.removeBanner') }}
          </UButton>
        </div>
      </div>

      <form class="space-y-4" @submit.prevent="updateEvent">
        <UFormField :label="t('admin.name')" class="w-full">
          <UInput v-model="editForm.name" size="xl" class="w-full text-xl" />
        </UFormField>
        <UFormField :label="t('admin.slug')" class="w-full">
          <UInput
            v-model="editForm.slug"
            size="lg"
            class="w-full font-mono"
            :placeholder="t('admin.slugPlaceholder')"
          />
        </UFormField>
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField :label="t('events.startDate')">
            <AppDatePicker v-model="editForm.startDate" size="lg" />
          </UFormField>
          <UFormField :label="t('events.endDate')">
            <AppDatePicker v-model="editForm.endDate" size="lg" />
          </UFormField>
        </div>
        <div class="flex justify-end">
          <UButton type="submit" color="primary">{{ t('admin.saveChanges') }}</UButton>
        </div>
      </form>
    </div>

    <!-- Votes section -->
    <div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 class="text-lg font-semibold">{{ t('admin.votesSection') }}</h2>
        <UButton
          v-if="ev.votes?.length"
          icon="i-tabler-layout-list"
          variant="subtle"
          color="neutral"
          size="sm"
          :aria-expanded="allVotesExpanded"
          @click="toggleAllVotePanels"
        >
          {{ allVotesExpanded ? t('admin.collapseAllVotes') : t('admin.expandAllVotes') }}
        </UButton>
      </div>

      <!-- Add vote form -->
      <div
        class="border-default bg-default flex items-center gap-3 rounded-xl border p-4 shadow-sm"
      >
        <UInput
          v-model="newVoteName"
          :placeholder="t('admin.voteNamePlaceholder')"
          :aria-label="t('admin.voteNamePlaceholder')"
          class="flex-1"
          @keydown.enter.prevent="addVote"
        />
        <UButton
          icon="i-tabler-plus"
          color="primary"
          :loading="isAddingVote"
          :disabled="!newVoteName.trim()"
          @click="addVote"
        >
          {{ t('admin.addVote') }}
        </UButton>
      </div>

      <!-- Vote panels -->
      <AdminVotePanel
        v-for="vote in ev.votes"
        :key="vote.id"
        :vote="vote"
        :event-id="eventId"
        :expanded="expandedVoteIds.has(vote.id)"
        @toggle="toggleVotePanel(vote.id)"
        @refresh="
          async (focusVoteId) => {
            await refresh()
            if (focusVoteId) await expandAndScrollToVote(focusVoteId)
          }
        "
        @update-vote="(fields) => patchVote(vote.id, fields)"
        @update-option="(optionId, fields) => patchOption(vote.id, optionId, fields)"
      />

      <div v-if="!ev.votes?.length" class="py-8 text-center">
        <p class="text-muted">{{ t('admin.noVotesYet') }}</p>
      </div>
    </div>

    <UModal
      v-model:open="showDeleteEventModal"
      :title="t('admin.deleteEvent')"
      :description="t('admin.deleteEventConfirm')"
    >
      <template #content>
        <div class="p-6">
          <h3 class="text-lg font-semibold">{{ t('admin.deleteEvent') }}</h3>
          <p class="text-muted mt-2">{{ t('admin.deleteEventConfirm') }}</p>
          <div class="mt-6 flex justify-end gap-3">
            <UButton variant="ghost" color="neutral" @click="showDeleteEventModal = false">
              {{ t('admin.cancel') }}
            </UButton>
            <UButton color="error" :loading="isDeletingEvent" @click="deleteEvent">
              {{ t('admin.delete') }}
            </UButton>
          </div>
        </div>
      </template>
    </UModal>
  </div>
  <ErrorState v-else :retrying="status === 'pending'" @retry="refresh()" />
</template>

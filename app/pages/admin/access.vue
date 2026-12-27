<script setup lang="ts">
import type {
  AdminAccessItemDto,
  AdminAccessSummaryDto,
  ApiListResponse,
} from '~~/shared/types/api'

definePageMeta({ layout: 'admin' })

const { t } = useI18n()
const toast = useToast()
const { getApiErrorDescription } = useApiErrorMessage()
const { formatDateTimeShort } = useLocaleFormatting()
const { data, pending, error, refresh } =
  await useFetch<ApiListResponse<AdminAccessItemDto, AdminAccessSummaryDto>>('/api/admin/access')
// A failed refresh after a change keeps the list on screen.
useLastGoodData(data)
const loadFailed = computed(() => Boolean(error.value) && !data.value)

const items = computed(() => data.value?.data ?? [])
const meta = computed(() => data.value?.meta ?? { total: 0, active: 0, env: 0 })
const email = ref('')
const isSubmitting = ref(false)
const busyId = ref<string | null>(null)
const relinkItem = ref<AdminAccessItemDto | null>(null)

function formatLastAccess(value: string | null) {
  return value ? formatDateTimeShort(value) : t('admin.accessNeverUsed')
}

function sourceLabel(item: AdminAccessItemDto) {
  if (item.source === 'both') return t('admin.accessSourceBoth')
  if (item.source === 'env') return t('admin.accessSourceEnv')
  return t('admin.accessSourceDatabase')
}

async function addAccess() {
  const value = email.value.trim().toLowerCase()
  if (!value) return

  isSubmitting.value = true
  try {
    await $fetch('/api/admin/access', {
      method: 'POST',
      body: { email: value, active: true },
    })
    email.value = ''
    toast.add({ title: t('admin.toasts.accessCreated'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({
      title: t('admin.toasts.accessCreateError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    isSubmitting.value = false
  }
}

async function toggleAccess(item: AdminAccessItemDto) {
  if (!item.databaseId) return

  busyId.value = item.id
  try {
    await $fetch(`/api/admin/access/${item.databaseId}`, {
      method: 'PUT',
      body: { active: !item.active },
    })
    toast.add({ title: t('admin.toasts.accessUpdated'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({
      title: t('admin.toasts.accessUpdateError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    busyId.value = null
  }
}

async function relinkAccess() {
  const item = relinkItem.value
  if (!item?.databaseId) return

  busyId.value = item.id
  try {
    await $fetch(`/api/admin/access/${item.databaseId}/relink`, { method: 'POST' })
    relinkItem.value = null
    toast.add({ title: t('admin.toasts.accessRelinked'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({
      title: t('admin.toasts.accessRelinkError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    busyId.value = null
  }
}

async function deleteAccess(item: AdminAccessItemDto) {
  if (!item.databaseId) return

  busyId.value = item.id
  try {
    await $fetch(`/api/admin/access/${item.databaseId}`, { method: 'DELETE' })
    toast.add({ title: t('admin.toasts.accessDeleted'), color: 'success' })
    await refresh()
  } catch (error) {
    toast.add({
      title: t('admin.toasts.accessDeleteError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    busyId.value = null
  }
}
</script>

<template>
  <div class="animate-fade-slide-up space-y-6">
    <div>
      <h1 class="text-2xl font-bold">{{ t('admin.access') }}</h1>
      <p class="text-muted mt-2 max-w-3xl text-sm">{{ t('admin.accessDescription') }}</p>
    </div>

    <div v-if="!loadFailed" class="grid gap-4 sm:grid-cols-3">
      <div class="border-default bg-default rounded-xl border p-4">
        <p class="text-muted text-sm">{{ t('admin.accessTotal') }}</p>
        <p class="mt-2 text-2xl font-semibold">{{ meta.total }}</p>
      </div>
      <div class="border-default bg-default rounded-xl border p-4">
        <p class="text-muted text-sm">{{ t('admin.accessActive') }}</p>
        <p class="mt-2 text-2xl font-semibold">{{ meta.active }}</p>
      </div>
      <div class="border-default bg-default rounded-xl border p-4">
        <p class="text-muted text-sm">{{ t('admin.accessEnv') }}</p>
        <p class="mt-2 text-2xl font-semibold">{{ meta.env }}</p>
      </div>
    </div>

    <form
      class="border-default bg-default flex flex-col gap-3 rounded-xl border p-4 sm:flex-row"
      @submit.prevent="addAccess"
    >
      <UInput
        v-model="email"
        type="email"
        class="min-w-0 flex-1"
        :placeholder="t('admin.accessEmailPlaceholder')"
        :aria-label="t('admin.accessEmailPlaceholder')"
      />
      <UButton type="submit" icon="i-tabler-plus" :loading="isSubmitting" :disabled="!email.trim()">
        {{ t('admin.accessAdd') }}
      </UButton>
    </form>

    <ErrorState v-if="loadFailed" :retrying="pending" @retry="refresh()" />

    <div v-else-if="pending && !data" class="space-y-3" aria-hidden="true">
      <USkeleton v-for="n in 3" :key="n" class="h-24 rounded-xl" />
    </div>

    <div v-else class="space-y-3">
      <div
        v-for="item in items"
        :key="item.id"
        class="border-default bg-default flex flex-col gap-4 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <p class="font-semibold break-all">{{ item.email }}</p>
            <UBadge :color="item.active ? 'success' : 'neutral'" variant="soft">
              {{ item.active ? t('admin.accessActiveBadge') : t('admin.accessInactiveBadge') }}
            </UBadge>
            <UBadge color="info" variant="soft">{{ sourceLabel(item) }}</UBadge>
          </div>
          <p class="text-muted mt-1 text-sm">
            {{ item.name || t('admin.accessPendingLogin') }}
          </p>
          <p class="text-muted text-sm">
            {{ t('admin.accessLastAccess') }}: {{ formatLastAccess(item.lastAccessAt) }}
          </p>
        </div>

        <div class="flex shrink-0 flex-wrap gap-2">
          <UButton
            v-if="item.databaseId && item.linked && !item.protectedByEnv"
            icon="i-tabler-link"
            variant="outline"
            color="neutral"
            :loading="busyId === item.id"
            @click="relinkItem = item"
          >
            {{ t('admin.accessRelink') }}
          </UButton>
          <UButton
            v-if="item.databaseId"
            variant="outline"
            color="neutral"
            :loading="busyId === item.id"
            @click="toggleAccess(item)"
          >
            {{ item.active ? t('admin.accessDisable') : t('admin.accessEnable') }}
          </UButton>
          <UButton
            v-if="item.databaseId && !item.protectedByEnv"
            icon="i-tabler-trash"
            color="error"
            variant="ghost"
            :aria-label="t('admin.accessDelete')"
            :loading="busyId === item.id"
            @click="deleteAccess(item)"
          />
        </div>
      </div>

      <p v-if="!items.length" class="text-muted py-10 text-center">{{ t('admin.accessEmpty') }}</p>
    </div>

    <UModal
      :open="relinkItem !== null"
      :title="t('admin.accessRelinkTitle')"
      :description="t('admin.accessRelinkConfirm', { email: relinkItem?.email ?? '' })"
      @update:open="(open: boolean) => !open && (relinkItem = null)"
    >
      <template #footer>
        <div class="flex w-full flex-wrap justify-end gap-2">
          <UButton variant="outline" color="neutral" @click="relinkItem = null">
            {{ t('admin.cancel') }}
          </UButton>
          <UButton icon="i-tabler-link" :loading="busyId !== null" @click="relinkAccess">
            {{ t('admin.accessRelink') }}
          </UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

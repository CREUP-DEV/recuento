<script setup lang="ts">
// Confirmation before a delete: Cancel closes it, Delete emits `confirm` (the
// parent closes it and sends the request).
const open = defineModel<boolean>('open', { required: true })

defineProps<{
  title: string
  message: string
}>()

const emit = defineEmits<{
  confirm: []
}>()

const { t } = useI18n()
</script>

<template>
  <UModal v-model:open="open" :title="title" :description="message">
    <template #content>
      <div class="p-6">
        <h3 class="text-lg font-semibold">{{ title }}</h3>
        <p class="text-muted mt-2">{{ message }}</p>
        <div class="mt-6 flex justify-end gap-3">
          <UButton variant="ghost" color="neutral" @click="open = false">
            {{ t('admin.cancel') }}
          </UButton>
          <UButton color="error" @click="emit('confirm')">{{ t('admin.delete') }}</UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>

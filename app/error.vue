<script setup lang="ts">
import type { NuxtError } from '#app'
import { en, es } from '@nuxt/ui/locale'
import { describeAppError } from '@/utils/errorDescriptions'

const { error } = defineProps<{
  error: NuxtError
}>()

const { locale, localeProperties, t, te } = useI18n({ useScope: 'global' })

const nuxtUiLocales = { es, en } as const
const currentLocale = computed(
  () => nuxtUiLocales[locale.value as keyof typeof nuxtUiLocales] ?? nuxtUiLocales.es
)

// A page that throws on purpose names its message (errors.voteNotFound);
// anything else gets a description by status, never the raw server message.
const described = computed(() =>
  describeAppError(
    error,
    (key) => t(key),
    (key) => te(key),
    500
  )
)
const status = computed(() => described.value.status ?? 500)

useHead({
  htmlAttrs: {
    // BCP 47 tag (es-ES, en-GB), not the route code.
    lang: computed(() => localeProperties.value.language ?? locale.value),
  },
})

useSeoMeta({
  title: () => `${status.value} | Recuento CREUP`,
  robots: 'noindex',
})

const handleError = async () => {
  await clearError({ redirect: '/' })
}

const route = useRoute()
watch(
  () => route.fullPath,
  async (newPath, oldPath) => {
    if (newPath !== oldPath) {
      await clearError()
    }
  }
)
</script>

<template>
  <UApp :locale="currentLocale">
    <div class="bg-default flex min-h-screen flex-col">
      <AppHeader />

      <main class="flex flex-1 items-center justify-center px-4 py-16">
        <div class="w-full max-w-xl text-center">
          <p aria-hidden="true" class="text-primary text-7xl font-bold sm:text-8xl">
            {{ status }}
          </p>
          <h1 class="font-heading mt-4 text-2xl font-semibold">
            {{ described.title }}
          </h1>
          <p class="text-muted mt-3">
            {{ described.description }}
          </p>
          <div class="mt-8 flex justify-center">
            <UButton size="lg" color="primary" @click="handleError">
              {{ t('common.goHome') }}
            </UButton>
          </div>
        </div>
      </main>

      <AppFooter />
    </div>
  </UApp>
</template>

<script setup lang="ts">
import { en, es } from '@nuxt/ui/locale'
import { describeAppError } from '@/utils/errorDescriptions'

const { locale, localeProperties, t, te } = useI18n()
const localePath = useLocalePath()

// The boundary catches errors thrown while rendering after hydration,
// including a page's 404 on client-side navigation. It shows the same
// translated title and description as error.vue, never the raw message.
function describeError(error: unknown) {
  return describeAppError(
    error,
    (key) => t(key),
    (key) => te(key)
  )
}

// Leaving the page clears the error, like error.vue does. afterEach runs
// before the new page renders, so it never clears that page's own error.
const errorBoundary = useTemplateRef<{ clearError: () => void }>('errorBoundary')
useRouter().afterEach((to, from) => {
  if (to.fullPath !== from.fullPath) errorBoundary.value?.clearError()
})

const nuxtUiLocales = { en, es } as const
const currentUiLocale = computed(
  () => nuxtUiLocales[locale.value as keyof typeof nuxtUiLocales] ?? nuxtUiLocales.es
)

useHead(() => ({
  htmlAttrs: {
    // BCP 47 tag (es-ES, en-GB), not the route code.
    lang: localeProperties.value.language ?? locale.value,
  },
  meta: [
    { name: 'robots', content: 'noindex, nofollow, noarchive' },
    { name: 'theme-color', content: '#792225' },
  ],
  titleTemplate: (titleChunk) => (titleChunk ? `${titleChunk} | Recuento CREUP` : 'Recuento CREUP'),
}))
</script>

<template>
  <NuxtRouteAnnouncer />
  <NuxtLoadingIndicator
    color="linear-gradient(90deg, var(--color-creup-red-700), var(--color-creup-red-500), var(--color-creup-blue-500))"
    error-color="var(--color-creup-red-800)"
    :height="3"
  />
  <UApp :locale="currentUiLocale">
    <NuxtErrorBoundary ref="errorBoundary">
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>

      <template #error="{ error, clearError }">
        <main class="bg-default flex min-h-screen items-center justify-center px-4 py-16">
          <div
            class="border-default bg-default w-full max-w-xl rounded-2xl border p-6 text-center shadow-sm sm:p-8"
          >
            <p v-if="describeError(error).status" class="text-primary text-4xl font-bold">
              {{ describeError(error).status }}
            </p>
            <h1 class="font-heading mt-3 text-2xl font-semibold">
              {{ describeError(error).title }}
            </h1>
            <p class="text-muted mt-3">
              {{ describeError(error).description }}
            </p>
            <div class="mt-6 flex flex-wrap justify-center gap-3">
              <UButton
                v-if="describeError(error).status !== 404"
                color="primary"
                @click="clearError()"
              >
                {{ t('common.retry') }}
              </UButton>
              <UButton
                :color="describeError(error).status === 404 ? 'primary' : 'neutral'"
                :variant="describeError(error).status === 404 ? 'solid' : 'outline'"
                :to="localePath('/')"
              >
                {{ t('common.goHome') }}
              </UButton>
            </div>
          </div>
        </main>
      </template>
    </NuxtErrorBoundary>
  </UApp>
</template>

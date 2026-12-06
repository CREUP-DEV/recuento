<script setup lang="ts">
withDefaults(
  defineProps<{
    class?: string
  }>(),
  {
    class: 'h-8 w-auto',
  }
)

const { t } = useI18n()
</script>

<template>
  <!-- Two plain images instead of UColorModeImage: NuxtImg (which it renders)
       adds an inline onerror during SSR that the CSP blocks. -->
  <img
    src="/nav/creup-site-header-logo-light.svg"
    :alt="t('app.title')"
    width="144"
    height="32"
    class="dark:hidden"
    :class="$props.class"
  />
  <img
    src="/nav/creup-site-header-logo-dark.svg"
    :alt="t('app.title')"
    width="144"
    height="32"
    class="hidden dark:block"
    :class="$props.class"
  />
</template>

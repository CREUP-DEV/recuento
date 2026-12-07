// Nuxt UI draws its own icons (close buttons, chevrons, the colour mode
// toggle, toasts) from Lucide by default. The app ships Tabler only, so every
// default is remapped here (the 'Nuxt UI icons (app/app.config.ts)' block in
// tests/app/icons.test.ts checks the list stays complete and that each icon
// exists).
//
// A plain typed object, not a defineAppConfig call: Nitro bundles this file
// into the server, where auto-imports are off (nuxt.config.ts), so that bare
// call would throw a ReferenceError when the server boots.
import type { AppConfigInput } from 'nuxt/schema'

export default {
  ui: {
    icons: {
      arrowDown: 'i-tabler-arrow-down',
      arrowLeft: 'i-tabler-arrow-left',
      arrowRight: 'i-tabler-arrow-right',
      arrowUp: 'i-tabler-arrow-up',
      caution: 'i-tabler-alert-circle',
      check: 'i-tabler-check',
      chevronDoubleLeft: 'i-tabler-chevrons-left',
      chevronDoubleRight: 'i-tabler-chevrons-right',
      chevronDown: 'i-tabler-chevron-down',
      chevronLeft: 'i-tabler-chevron-left',
      chevronRight: 'i-tabler-chevron-right',
      chevronUp: 'i-tabler-chevron-up',
      close: 'i-tabler-x',
      copy: 'i-tabler-copy',
      copyCheck: 'i-tabler-copy-check',
      dark: 'i-tabler-moon',
      drag: 'i-tabler-grip-vertical',
      edit: 'i-tabler-pencil',
      ellipsis: 'i-tabler-dots',
      error: 'i-tabler-circle-x',
      external: 'i-tabler-arrow-up-right',
      eye: 'i-tabler-eye',
      eyeOff: 'i-tabler-eye-off',
      file: 'i-tabler-file',
      folder: 'i-tabler-folder',
      folderOpen: 'i-tabler-folder-open',
      hash: 'i-tabler-hash',
      info: 'i-tabler-info-circle',
      light: 'i-tabler-sun',
      loading: 'i-tabler-loader-2',
      menu: 'i-tabler-menu-2',
      minus: 'i-tabler-minus',
      panelClose: 'i-tabler-layout-sidebar-left-collapse',
      panelOpen: 'i-tabler-layout-sidebar-left-expand',
      plus: 'i-tabler-plus',
      reload: 'i-tabler-rotate',
      search: 'i-tabler-search',
      star: 'i-tabler-star',
      stop: 'i-tabler-player-stop',
      success: 'i-tabler-circle-check',
      system: 'i-tabler-device-desktop',
      tip: 'i-tabler-bulb',
      trash: 'i-tabler-trash',
      upload: 'i-tabler-upload',
      warning: 'i-tabler-alert-triangle',
    },
  },
} satisfies AppConfigInput

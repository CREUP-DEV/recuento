import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { getOptionalConfigString, getOptionalConfigUrl } from './shared/utils/config'

const isDev = process.env.NODE_ENV !== 'production'

const siteUrl =
  getOptionalConfigUrl(process.env.NUXT_SITE_URL, 'NUXT_SITE_URL') ?? 'http://localhost:3000'
const umamiHost = getOptionalConfigUrl(process.env.NUXT_UMAMI_HOST, 'NUXT_UMAMI_HOST')
const umamiOrigin = umamiHost ? new URL(umamiHost).origin : null
const cspReportUri = getOptionalConfigString(process.env.NUXT_CSP_REPORT_URI)
const adminAuthHandler = './server/handlers/admin-auth.ts'

const buildCsp = () => ({
  'default-src': ["'self'"],
  'script-src': [
    "'self'",
    "'nonce-{{nonce}}'",
    "'strict-dynamic'",
    ...(isDev ? ["'unsafe-eval'"] : []),
  ],
  'style-src': ["'self'", "'unsafe-inline'"],
  'style-src-attr': ["'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:', 'https://lh3.googleusercontent.com'],
  'font-src': ["'self'", 'data:'],
  'connect-src': [
    "'self'",
    ...(umamiOrigin ? [umamiOrigin] : []),
    ...(isDev ? ['ws:', 'wss:'] : []),
  ],
  'frame-ancestors': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  ...(cspReportUri ? { 'report-uri': [cspReportUri] } : {}),
})

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  // Keep pinned to reviewed behavior. Bump deliberately with Nuxt upgrades.
  compatibilityDate: '2025-11-01',
  devtools: { enabled: isDev },
  app: {
    head: {
      title: 'Recuento CREUP',
      htmlAttrs: {
        lang: 'es',
      },
    },
  },
  vite: {
    plugins: [tailwindcss()],
    server: {
      allowedHosts: isDev ? ['localhost', '127.0.0.1', '.trycloudflare.com'] : undefined,
    },
    optimizeDeps: {
      include: ['better-auth/vue', 'zod'],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) {
              return
            }

            if (
              id.includes('node_modules/.pnpm/reka-ui') ||
              id.includes('node_modules/reka-ui/') ||
              id.includes('node_modules/.pnpm/@floating-ui') ||
              id.includes('node_modules/@floating-ui/')
            ) {
              return 'vendor_reka'
            }

            if (
              id.includes('node_modules/.pnpm/tailwind-variants') ||
              id.includes('node_modules/tailwind-variants/') ||
              id.includes('node_modules/.pnpm/tailwind-merge') ||
              id.includes('node_modules/tailwind-merge/') ||
              id.includes('node_modules/.pnpm/class-variance-authority') ||
              id.includes('node_modules/class-variance-authority/')
            ) {
              return 'vendor_ui_styles'
            }
          },
        },
      },
    },
  },
  alias: {
    '#db': resolve('./server/db'),
    '#server-utils': resolve('./server/utils'),
    '#validation': resolve('./server/validation'),
  },
  modules: [
    'nuxt-security',
    '@nuxt/ui',
    '@nuxt/fonts',
    '@nuxt/eslint',
    '@nuxtjs/i18n',
    '@nuxt/icon',
    '@nuxt/image',
    '@vueuse/nuxt',
    '@nuxt/a11y',
    'nuxt-umami',
  ],

  security: {
    nonce: true,
    // nuxt-security keys its rate limiter on the client IP plus the route rule
    // that matches, with a fixed window per bucket. At an assembly the whole
    // room (public viewers and the Mesa counting votes) comes out of one public
    // IP (venue Wi-Fi NAT), so a per-IP budget is a budget for the whole room:
    // the default 150 requests per 5 minutes would answer 429 to everyone after
    // a single vote opens. This bucket is sized for a room; the admin API and
    // the SSE stream go without it (see the route rules below).
    rateLimiter: {
      tokensPerInterval: 12000,
      interval: 300000,
    },
    headers: {
      contentSecurityPolicy: buildCsp(),
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: 'same-site',
      strictTransportSecurity: {
        maxAge: 31536000,
        includeSubdomains: true,
      },
      xContentTypeOptions: 'nosniff',
      xFrameOptions: 'DENY',
      referrerPolicy: 'strict-origin-when-cross-origin',
      permissionsPolicy: {
        camera: [],
        microphone: [],
        geolocation: [],
      },
    },
  },

  icon: {
    provider: 'server',
    fallbackToApi: false,
    collections: ['tabler', 'circle-flags', 'lucide'],
    serverBundle: {
      collections: ['tabler', 'circle-flags', 'lucide'],
    },
  },

  runtimeConfig: {
    siteUrl: siteUrl,
    umamiHost: umamiHost ?? undefined,
    public: {
      siteUrl: siteUrl,
    },
  },

  nitro: {
    compressPublicAssets: true,
    prerender: {
      crawlLinks: false,
      failOnError: true,
    },
    alias: {
      '#db': resolve('./server/db'),
      '#server-utils': resolve('./server/utils'),
      '#validation': resolve('./server/validation'),
    },
    typescript: {
      tsConfig: {
        compilerOptions: {
          paths: {
            '#db': ['../server/db/index.ts'],
            '#db/*': ['../server/db/*'],
            '#server-utils': ['../server/utils/index.ts'],
            '#server-utils/*': ['../server/utils/*'],
            '#validation': ['../server/validation/index.ts'],
            '#validation/*': ['../server/validation/*'],
          },
        },
      },
    },
  },

  css: ['~/assets/css/main.css'],

  routeRules: {
    '/**': {
      headers: {
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
      },
    },
    '/local': {
      headers: {
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
      },
      ssr: false,
    },
    '/api/**': {
      headers: {
        'X-Robots-Tag': 'noindex, nofollow, noarchive',
      },
    },
    '/_nuxt/**': {
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    },
    // A route-level `false` wins over the global limiter: nuxt-security merges
    // matching rules most specific first and keeps the first non-null value.
    // The admin API needs an admin session first (server/handlers/admin-auth.ts),
    // and every +1/-1 is a request, so counting a large vote must never be
    // throttled by the room's own traffic.
    '/api/admin/**': {
      security: {
        rateLimiter: false,
      },
    },
    // The stream is bounded by its own per-IP and process-wide connection caps
    // (server/utils/sseManager.ts); a reconnect wave after a deploy must not
    // answer 429 to the room.
    '/api/sse/**': {
      security: {
        rateLimiter: false,
      },
    },
    '/admin/**': {
      security: {
        headers: {
          contentSecurityPolicy: buildCsp(),
        },
      },
    },
  },

  // Nitro registers `middleware: true` handlers with `h3App.use(route, ...)`,
  // which prefix-matches literally: a `/**` suffix never matches a real path
  // and the middleware silently never runs. The admin handler is mounted
  // without a route and matches /api/admin itself, so event.path stays whole.
  serverHandlers: [
    {
      middleware: true,
      handler: adminAuthHandler,
    },
  ],

  i18n: {
    vueI18n: './i18n.config.ts',
    locales: [
      {
        code: 'es',
        language: 'es-ES',
        file: 'es.json',
        name: 'Español',
        flag: 'i-circle-flags-es',
      },
      {
        code: 'en',
        language: 'en-GB',
        file: 'en.json',
        name: 'English',
        flag: 'i-circle-flags-gb',
      },
    ],
    defaultLocale: 'es',
    baseUrl: siteUrl,
    strategy: 'prefix_except_default',
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'user-locale',
      fallbackLocale: 'es',
      redirectOn: 'root',
    },
  },

  // Performance optimizations
  experimental: {
    payloadExtraction: false,
    renderJsonPayloads: true,
    componentIslands: true,
  },

  // Image optimization
  image: {
    quality: 80,
    format: ['webp', 'avif', 'png', 'jpg'],
    screens: {
      xs: 320,
      sm: 640,
      md: 768,
      lg: 1024,
      xl: 1280,
      '2xl': 1536,
    },
  },

  // Accessibility testing (dev only)
  a11y: {
    enabled: isDev,
    defaultHighlight: false,
    logIssues: true,
  },

  // Umami Analytics — self-hosted, cookie-free measurement
  umami: {
    autoTrack: true,
    host: umamiHost ?? undefined,
    ignoreLocalhost: true,
    proxy: 'cloak',
  },
})

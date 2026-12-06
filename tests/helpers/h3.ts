import {
  createApp,
  createRouter,
  defineEventHandler,
  getRequestURL,
  send,
  setResponseHeader,
  setResponseStatus,
  toWebHandler,
  type EventHandler,
  type H3Error,
  type H3Event,
} from 'h3'

export interface TestRequest {
  method?: string
  path?: string
  headers?: Record<string, string>
  body?: unknown
}

// Same JSON body as Nitro's production error handler
// (nitropack/dist/runtime/internal/error/prod.mjs): unhandled errors (plain
// throws, a ZodError) become a bare 500 with no message or data.
async function nitroErrorHandler(error: H3Error, event: H3Event) {
  const isSensitive = error.unhandled || error.fatal
  const statusCode = error.statusCode || 500
  const statusMessage = error.statusMessage || 'Server Error'
  setResponseStatus(event, statusCode, statusMessage)
  setResponseHeader(event, 'content-type', 'application/json')
  await send(
    event,
    JSON.stringify({
      error: true,
      url: getRequestURL(event).href,
      statusCode,
      statusMessage,
      message: isSensitive ? 'Server Error' : error.message,
      data: isSensitive ? undefined : error.data,
    })
  )
}

function createTestApp() {
  return createApp({ onError: nitroErrorHandler })
}

/**
 * Runs an h3 handler on an h3 app that answers errors like Nitro, and returns
 * the response.
 */
export async function runHandler(handler: EventHandler, request: TestRequest = {}) {
  const app = createTestApp()
  app.use(handler)
  return sendRequest(app, request)
}

/**
 * Mounts `middleware` without a route (like the admin-auth server handler)
 * in front of a router with `routes`, and sends one request through it.
 */
export async function runWithMiddleware(
  middleware: EventHandler,
  routes: Record<string, EventHandler>,
  request: TestRequest = {}
) {
  const app = createTestApp()
  app.use(middleware)
  const router = createRouter()
  for (const [path, handler] of Object.entries(routes)) router.use(path, handler)
  app.use(router)
  return sendRequest(app, request)
}

async function sendRequest(app: ReturnType<typeof createApp>, request: TestRequest) {
  const { method = 'GET', path = '/', headers = {}, body } = request
  const web = toWebHandler(app)
  const response = await web(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    })
  )
  const text = await response.text()
  let json: unknown
  try {
    json = text ? JSON.parse(text) : undefined
  } catch {
    json = undefined
  }
  return { status: response.status, headers: response.headers, text, json }
}

export const okHandler = defineEventHandler(() => ({ ok: true }))

// The zone every date is shown in, on the server (SSR) and in the browser
// alike, so both render the same day. server/db/index.ts sets it as the
// PostgreSQL session zone on every connection, whatever the process TZ (which
// only affects log timestamps), so event dates are validated, stored and shown
// in this one zone.
export const APP_TIME_ZONE = 'Europe/Madrid'

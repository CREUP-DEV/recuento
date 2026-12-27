# Recuento CREUP

Página pública para consultar en tiempo real y en histórico los resultados de las votaciones de las asambleas de CREUP (Coordinadora de Representantes de Estudiantes de Universidades Públicas).

## Qué incluye

- Página pública con resultados de votaciones en tiempo real vía SSE (Server-Sent Events).
- Panel de administración para gestionar eventos, votaciones y opciones de voto.
- Conteo de votos con botones +1/-1 y atajos de teclado.
- Votaciones temporales que cualquiera puede crear y gestionar sin guardarse ni sincronizarse con otros usuarios.
- Banners de evento recortados a 1400×400 px y convertidos a WebP al subirlos.
- Modo proyector: la votación a pantalla completa, con letra que se adapta a la pantalla y sin que se apague.
- Internacionalización (es por defecto, en-GB secundario).
- Modo oscuro.
- Accesibilidad (skip links, semántica, `prefers-reduced-motion`).
- Sin indexación SEO (`noindex`, `nofollow` en todas las rutas).
- Analítica con Umami.

## Stack

- Nuxt 4 + Nitro
- Nuxt UI v4 + Tailwind CSS 4
- `@nuxtjs/i18n`
- PostgreSQL + Drizzle ORM
- `better-auth` con Google OAuth para el panel de administración
- SSE (Server-Sent Events) para actualizaciones en tiempo real
- `nuxt-umami` para analítica

## Desarrollo local

```sh
corepack enable          # usa la versión de pnpm fijada en package.json
pnpm install
cp .env.example .env     # y rellena los valores
docker compose up -d postgres adminer
pnpm db:migrate
pnpm dev
```

Si ya tenías una base de datos local con el volumen montado en `/var/lib/postgresql/data`, no recrees el contenedor todavía: sigue antes «Volumen de PostgreSQL 18» en [DEPLOYMENT.md](DEPLOYMENT.md).

`pnpm db:generate` solo hace falta después de cambiar `server/db/schema.ts`: en una instalación nueva crearía una migración sobrante.

Requisitos:

- Node.js 24 o superior
- pnpm 12 (`packageManager` en `package.json`; con `corepack enable` se usa esa versión)
- Docker y Docker Compose

### Google OAuth en local

Para entrar al panel en local, crea un cliente OAuth de tipo «Aplicación web» en Google Cloud con:

- origen autorizado: `http://localhost:3000`
- URI de redirección: `http://localhost:3000/api/auth/callback/google`

Pon su ID y su secreto en `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`, y tu cuenta de Google en `ADMIN_EMAILS`. Las cuentas que no estén en la lista de administradores no pueden iniciar sesión.

## Variables de entorno

La mayor parte de la configuración es runtime, pero `NUXT_SITE_URL` y la configuración de Umami también se leen durante el build de Nuxt. Si despliegas con `deploy.sh`, esas variables deben existir en la máquina local desde la que construyes la imagen.

En desarrollo local, `NUXT_SITE_URL` puede quedarse en `http://localhost:3000`. Si la imagen de producción necesita compilarse con otro origen público, define `NUXT_DEPLOY_SITE_URL`; `deploy.sh` usará esa variable solo para el build y mantendrá `NUXT_SITE_URL` como configuración runtime.

Mínimas:

| Variable               | Descripción                                            |
| ---------------------- | ------------------------------------------------------ |
| `NUXT_SITE_URL`        | Origen del sitio (ej. `http://localhost:3000`)         |
| `NUXT_DEPLOY_SITE_URL` | Origen público opcional usado por `deploy.sh` al build |
| `APP_SECRET`           | Secreto para sesiones de Better Auth                   |
| `ADMIN_EMAILS`         | Emails de administradores separados por coma           |
| `GOOGLE_CLIENT_ID`     | ID de cliente OAuth de Google                          |
| `GOOGLE_CLIENT_SECRET` | Secreto de cliente OAuth de Google                     |
| `DATABASE_URL`         | URL de conexión a PostgreSQL                           |

Opcionales:

| Variable                     | Descripción                                                                                                                                                                                                                                | Default          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| `TZ`                         | Zona horaria del proceso: solo afecta a las horas de los logs. Las fechas y la sesión de PostgreSQL usan siempre `Europe/Madrid` (`APP_TIME_ZONE`)                                                                                         | `Europe/Madrid`  |
| `DATABASE_MAX_CONNECTIONS`   | Máximo de conexiones al pool de BD (cada instancia abre 1 más para el relé SSE)                                                                                                                                                            | `10`             |
| `SSE_MAX_CONNECTIONS_PER_IP` | Máximo de conexiones en directo (SSE) desde una misma IP; toda la sala comparte la IP pública de la red del lugar, y cada pestaña abre una. Se lee al arrancar; un valor vacío o no válido usa el default y avisa en el log (`sse.config`) | `500`            |
| `SSE_MAX_CONNECTIONS`        | Máximo de conexiones en directo (SSE) por instancia; también limita el valor por IP. Se lee al arrancar, igual que el anterior                                                                                                             | `3000`           |
| `APP_BANNERS_DIR`            | Carpeta donde se guardan los banners                                                                                                                                                                                                       | `public/banners` |
| `SESSION_REVOKE_TOKEN`       | Token con el que la Intranet cierra las sesiones de una cuenta (`POST /api/internal/sessions/revoke`); sin él, ese endpoint responde 503                                                                                                   |                  |
| `APP_PORT`                   | Puerto del host en el compose de producción (solo en `127.0.0.1`)                                                                                                                                                                          | `3000`           |
| `BETTER_AUTH_URL`            | Origen para Better Auth si difiere de `NUXT_SITE_URL` (después prueba `SITE_URL`)                                                                                                                                                          | `NUXT_SITE_URL`  |
| `NUXT_UMAMI_HOST`            | Host de Umami para analítica                                                                                                                                                                                                               | —                |
| `NUXT_UMAMI_ID`              | ID del sitio en Umami                                                                                                                                                                                                                      | —                |
| `NUXT_UMAMI_TAG`             | Nombre del data attribute de Umami                                                                                                                                                                                                         | —                |
| `NUXT_CSP_REPORT_URI`        | Endpoint opcional para reportes CSP                                                                                                                                                                                                        | —                |

Variables útiles en local:

| Variable            | Descripción                  | Default |
| ------------------- | ---------------------------- | ------- |
| `POSTGRES_USER`     | Usuario de PostgreSQL        | —       |
| `POSTGRES_PASSWORD` | Contraseña de PostgreSQL     | —       |
| `POSTGRES_DB`       | Nombre de la base de datos   | —       |
| `POSTGRES_PORT`     | Puerto externo de PostgreSQL | `5433`  |
| `ADMINER_PORT`      | Puerto de Adminer            | `8089`  |

## Scripts útiles

| Script             | Descripción                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`         | Servidor de desarrollo                                                                                       |
| `pnpm build`       | Construir para producción                                                                                    |
| `pnpm preview`     | Previsualizar build                                                                                          |
| `pnpm lint:fix`    | Lint + fix automático                                                                                        |
| `pnpm format`      | Formatea con oxfmt                                                                                           |
| `pnpm typecheck`   | Verificación de tipos                                                                                        |
| `pnpm test`        | Tests (Vitest); `pnpm test:watch` en vivo                                                                    |
| `pnpm verify`      | Lint, formato, tipos (app, scripts y tests) y tests sin modificar nada; no construye. Lo ejecuta `deploy.sh` |
| `pnpm db:generate` | Genera migración tras cambios en el esquema                                                                  |
| `pnpm db:migrate`  | Aplica migraciones pendientes                                                                                |
| `pnpm db:studio`   | Abre Drizzle Studio                                                                                          |

## Despliegue en producción

El despliegue recomendado es:

- build local con `deploy.sh`, que antes pasa `pnpm verify` y se niega si hay una votación abierta, si hay cambios sin commit (salvo con `--allow-dirty`) o si el origen público no es `https://`
- push a GHCR reutilizando la sesión actual de Docker
- `docker compose pull` + copia de la base de datos + migraciones + restart en el VPS

```sh
bash ./deploy.sh
bash ./deploy.sh --rollback   # vuelve a la imagen anterior; no revierte migraciones
```

Detalles en [DEPLOYMENT.md](DEPLOYMENT.md#rollback-y-copias).

Si usas Umami, asegúrate de que `NUXT_UMAMI_HOST` y `NUXT_UMAMI_ID` estén definidos en el entorno local antes de ejecutar `deploy.sh`; ponerlos solo en el `.env` del VPS no reconfigura una imagen ya construida. Lo mismo aplica a `NUXT_DEPLOY_SITE_URL` si el build debe salir con un origen distinto al `localhost` usado en desarrollo.

Archivos clave:

- `docker-compose.production.example.yml`
- `deploy/nginx/recuento.production.example.conf`
- [`DEPLOYMENT.md`](./DEPLOYMENT.md)

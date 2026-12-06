# Recuento CREUP — Despliegue

Despliegue recomendado: build local con `deploy.sh`, push a GHCR y actualización remota con `docker compose`.

Archivos de referencia:

- `deploy.sh`
- `docker-compose.production.example.yml`
- `deploy/nginx/recuento.production.example.conf`

## Requisitos

Local:

- Docker con Buildx
- `git`
- `ssh`
- acceso a GHCR
- Node.js 24 o superior, que también usa la comprobación de votación abierta
- `pnpm` (la versión de `packageManager`) con las dependencias instaladas (`pnpm install`): `deploy.sh` ejecuta `pnpm verify` antes del build (`DEPLOY_SKIP_VERIFY=1` se lo salta)

VPS:

- Docker Engine + Compose
- NGINX
- `certbot`

## Lo mínimo que debes tener

En tu máquina local, variables para `deploy.sh`:

```env
VPS_HOST=usuario@servidor
REMOTE_DIR=/ruta/al/proyecto/recuento
NUXT_SITE_URL=https://recuento.creup.es
NUXT_UMAMI_HOST=https://umami.example.com
NUXT_UMAMI_ID=<site-id>

# Por defecto, deploy.sh reutiliza la sesión de `docker login ghcr.io`
# que ya tengas abierta en local.

# Solo si el compose remoto vive fuera de REMOTE_DIR
COMPOSE_DIR=/ruta/donde-esta-el-compose

# Solo si el servicio app no se llama "app"
COMPOSE_APP_SERVICE=app

# Solo si hay un servicio PostgreSQL en ese compose
COMPOSE_POSTGRES_SERVICE=postgres

# Solo si NGINX vive en el mismo Compose y quieres recargarlo tras recrear la app
COMPOSE_NGINX_SERVICE=nginx

# Solo si quieres forzar login explícito desde el script
# GHCR_LOGIN=true
# GHCR_USERNAME=<usuario>
# GHCR_TOKEN=<token>

IMAGE_NAME=ghcr.io/creup-dev/recuento
DOCKER_PLATFORM=linux/amd64
APPLY_MIGRATIONS_ON_DEPLOY=true
DEPLOY_IMAGE_RETENTION=2

# Copia de la base de datos antes de migrar (ver "Rollback y copias")
DEPLOY_DB_BACKUP=true
DEPLOY_DB_BACKUP_DIR=backups/recuento
DEPLOY_DB_BACKUP_RETENTION=10

# Solo para desplegar a sabiendas con una votación abierta
# DEPLOY_ALLOW_OPEN_VOTE=true

# Solo en una emergencia: despliega sin pasar `pnpm verify`
# DEPLOY_SKIP_VERIFY=1
```

Importante:

- `COMPOSE_APP_SERVICE` y `COMPOSE_POSTGRES_SERVICE` son nombres de servicio de Compose, no `container_name`.
- `COMPOSE_DIR` puede apuntar al directorio del proyecto o a un Compose raíz que incluya varios proyectos con `include`.
- En el Compose raíz, `COMPOSE_POSTGRES_SERVICE` es el PostgreSQL de ese Compose: `deploy.sh` solo lo arranca si está parado (`up -d --no-recreate --wait`), y lanza la migración y la app con `--no-deps`, para no recrearlo nunca aunque su configuración haya cambiado. Después espera hasta 150 s a que la app esté `healthy`.
- Todos los `docker compose` del script remoto leen de `/dev/null` (el script llega por la entrada estándar y un `exec` sin eso se comía el resto), y `deploy.sh` termina con error si el lado remoto no llega al final.
- Cuando se usa un Compose raíz compartido, `deploy.sh` opera solo sobre `COMPOSE_APP_SERVICE`; no ejecutes `docker compose up -d` global.
- La imagen se referencia como `${RECUENTO_IMAGE:-…}`, nunca como un `${IMAGE}` genérico, para que no colisione en un `.env` compartido. `deploy.sh` ya exporta `RECUENTO_IMAGE`.
- Si usas PostgreSQL externo, normalmente no necesitas `COMPOSE_POSTGRES_SERVICE`.
- Si NGINX corre como servicio del mismo Compose, deja `COMPOSE_NGINX_SERVICE` definido para recargarlo tras recrear la app. Esto evita que conserve DNS interno antiguo del contenedor recreado.
- Si ya hiciste `docker login ghcr.io` en local, no pongas `GHCR_USERNAME` ni `GHCR_TOKEN` en `.env`.
- `NUXT_SITE_URL` y la configuración de Umami se inyectan en el build local de Nuxt. Si solo las defines en el `.env` del VPS, la imagen ya saldrá sin esa configuración.
- `DEPLOY_IMAGE_RETENTION` controla cuántas imágenes Docker de `IMAGE_NAME` se conservan en el VPS. Por defecto mantiene 2. La limpieza nunca borra la imagen en marcha ni la de `.recuento-previous-image` (el destino del rollback). Usa `0` para desactivarla.

En el VPS:

- `docker-compose.yml`
- `.env`
- directorio persistente para banners

También es válido que este proyecto viva como archivo incluido desde un Compose raíz compartido:

```yaml
include:
  - recuento/docker-compose.yml
```

En ese caso, ajusta `COMPOSE_DIR` al directorio del Compose raíz y `COMPOSE_APP_SERVICE` al nombre real del servicio de Recuento.

## Preparación rápida del VPS

```bash
mkdir -p /ruta/al/proyecto/recuento/data/banners
sudo chown -R 1000:1000 /ruta/al/proyecto/recuento/data
```

Copia el compose de ejemplo y ajústalo:

```bash
scp docker-compose.production.example.yml usuario@servidor:/ruta/al/proyecto/recuento/docker-compose.yml
```

## `.env` de producción

Variables mínimas:

```env
NUXT_SITE_URL=https://recuento.creup.es
TZ=Europe/Madrid
APP_SECRET=<secret>
ADMIN_EMAILS=admin@example.com
GOOGLE_CLIENT_ID=<google-client-id>
GOOGLE_CLIENT_SECRET=<google-client-secret>
DATABASE_URL=postgresql://usuario:password@host:5432/recuento?schema=public
APP_PORT=3000
APP_BANNERS_DIR=./data/banners
APPLY_MIGRATIONS_ON_DEPLOY=true
COMPOSE_APP_SERVICE=app
COMPOSE_POSTGRES_SERVICE=postgres
COMPOSE_NGINX_SERVICE=nginx
```

Opcionales:

```env
NUXT_UMAMI_HOST=https://umami.example.com
NUXT_UMAMI_ID=<site-id>
NUXT_CSP_REPORT_URI=https://recuento.creup.es/api/csp/report
```

## Google OAuth

En Google Cloud:

- `Authorized JavaScript origins`: `https://recuento.creup.es`
- `Authorized redirect URIs`: `https://recuento.creup.es/api/auth/callback/google`

## NGINX

Usa `deploy/nginx/recuento.production.example.conf` como base.

Puntos obligatorios:

- `X-Forwarded-For $remote_addr`
- `Host $host` y `X-Forwarded-Proto $scheme`: la comprobación de origen de las mutaciones de admin compara la cabecera `Origin` con la URL que reconstruye a partir de ellas; sin ellas, cada +1/-1 de la Mesa responde 403
- `proxy_buffering off` para `/api/sse/`
- bloquear `/health`
- servir la app en HTTPS

Instalación típica:

```bash
scp deploy/nginx/recuento.production.example.conf usuario@servidor:/tmp/recuento.conf
ssh usuario@servidor
sudo mv /tmp/recuento.conf /etc/nginx/sites-available/recuento
sudo ln -sf /etc/nginx/sites-available/recuento /etc/nginx/sites-enabled/recuento
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d recuento.creup.es --non-interactive --agree-tos -m admin@creup.es
```

## Desplegar

```bash
bash ./deploy.sh
```

El script:

1. ejecuta `pnpm verify` (lint, formato, tipos y tests) sobre el árbol de trabajo con el que se construye la imagen; si falla, no despliega (`DEPLOY_SKIP_VERIFY=1` se lo salta)
2. comprueba en `NUXT_DEPLOY_SITE_URL/api/votes/active` (o `NUXT_SITE_URL` si la primera no está definida) que no haya una votación abierta (ver más abajo)
3. construye la imagen en local
4. publica la imagen en GHCR usando la sesión actual de Docker o un login explícito si `GHCR_LOGIN=true`
5. vuelve a comprobar que no haya una votación abierta, porque el build tarda minutos
6. conecta por SSH
7. hace `docker compose pull` solo del servicio app
8. si las migraciones están activadas: vuelca la base de datos (`DEPLOY_DB_BACKUP`) y después migra; si el volcado falla o sale vacío, no migra ni despliega
9. apunta en `.recuento-previous-image` la imagen que estaba en marcha, fijada por su digest del registro (`…/recuento@sha256:…`) para que una etiqueta movida, como `:latest`, no apunte a la build nueva. Solo si estaba `healthy` (o no tiene healthcheck); si no, conserva el destino de rollback anterior, para que arreglar un despliegue fallido sin volver atrás no convierta la imagen rota en el destino
10. recrea solo el servicio app y espera a que esté `healthy`
11. recarga NGINX si `COMPOSE_NGINX_SERVICE` existe en el Compose
12. borra imágenes antiguas de `IMAGE_NAME` en el VPS, conservando `DEPLOY_IMAGE_RETENTION`

### Votación abierta

Recrear el contenedor corta durante unos segundos todas las conexiones en directo (pantallas de la sala y proyector) y hace fallar los +1/-1 de la Mesa. Por eso `deploy.sh` consulta la votación activa del sitio público antes del build y otra vez justo antes de desplegar:

- si hay una abierta y la terminal es interactiva, pregunta `[y/N]`; sin terminal (script, CI), termina con error. Un «sí» vale para las dos comprobaciones;
- si no puede comprobarlo (la URL no es HTTPS, faltan `curl` o `node` en local, o el sitio no responde), hace lo mismo: pregunta o termina con error. La URL debe ser el origen público HTTPS; una barra final se ignora;
- bajo WSL usa el `node.exe` de Windows si la distribución no tiene `node`;
- `DEPLOY_ALLOW_OPEN_VOTE=true` se salta la comprobación;
- solo ve votaciones visibles: una votación abierta pero oculta no se detecta.

El rollback no hace esta comprobación: es para emergencias.

## Rollback y copias

Volver a la imagen que estaba en marcha antes del último despliegue:

```bash
bash ./deploy.sh --rollback
```

O a una etiqueta concreta (el SHA corto del commit) o a una referencia completa:

```bash
bash ./deploy.sh --rollback 4fa1da1
bash ./deploy.sh --rollback ghcr.io/creup-dev/recuento:4fa1da1
```

El rollback no construye nada: usa esa imagen si sigue en el VPS, así que funciona aunque GHCR no responda; si ya no está (por ejemplo, la borró la limpieza de `DEPLOY_IMAGE_RETENTION`), la descarga, y entonces sí necesita GHCR y credenciales válidas. Después recrea solo el servicio app, espera a que esté `healthy`, la persiste en `RECUENTO_IMAGE` y recarga NGINX. Si un despliegue no llega a `healthy`, el propio script indica el comando de rollback.

**El rollback no revierte migraciones.** Una imagen anterior solo funciona si las migraciones aplicadas después son compatibles hacia atrás (columnas o tablas nuevas, nunca renombrados ni borrados). Si no lo son, restaura la copia previa.

Cada despliegue que migra vuelca antes la base de datos con `pg_dump --format=custom` en `COMPOSE_DIR/DEPLOY_DB_BACKUP_DIR` (por defecto `backups/recuento/recuento-<fecha UTC>-before-<tag>.dump`, con permisos `600`). Se conservan las `DEPLOY_DB_BACKUP_RETENTION` más recientes (`0` las conserva todas). Usa la `DATABASE_URL` de la propia app y el `pg_dump` del servicio `COMPOSE_POSTGRES_SERVICE`; la contraseña pasa por un `.pgpass` temporal dentro del contenedor, nunca por la línea de comandos (visible con `ps` en el VPS). Si el volcado falla o sale vacío, no migra ni despliega. Con PostgreSQL externo (sin ese servicio) avisa y migra sin copia, así que haz tú la copia antes de migraciones arriesgadas. `DEPLOY_DB_BACKUP=false` la desactiva.

Restaurar una copia (sustituye el contenido de la base de datos de Recuento; para la app antes y vuelve a arrancarla después):

```bash
cd /ruta/del/compose
docker compose stop app
# 1. Vacía la base de datos de Recuento, también lo que crearon migraciones posteriores a la copia
docker compose exec -T postgres psql -U usuario -d recuento --no-password -v ON_ERROR_STOP=1 -c "BEGIN; DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; COMMIT;"
# 2. Restaura todo o nada
docker compose exec -T postgres pg_restore --single-transaction --exit-on-error --no-owner --no-password -U usuario -d recuento < backups/recuento/recuento-<fecha>-before-<tag>.dump
docker compose up -d --no-deps app
```

`usuario` y `recuento` son el usuario y la base de datos de la `DATABASE_URL` de Recuento, y `app` y `postgres` los servicios de tu Compose.

No uses `pg_restore --clean`: solo borra los objetos que están en la copia, así que las tablas, tipos o secuencias que creó una migración posterior sobreviven, una clave foránea hacia una tabla de la copia hace fallar su borrado, y `drizzle.__drizzle_migrations` vuelve atrás, de modo que el siguiente despliegue falla con `already exists`. Por eso el paso 1 vacía los esquemas `public` y `drizzle` y el paso 2 restaura sin `--clean`. `--single-transaction` hace que la restauración sea todo o nada: si `pg_restore` termina con error, la base de datos queda vacía; no arranques la app, corrige el problema y repite los dos pasos. Si el paso 1 falla por permisos, no se ha borrado nada: ejecútalo como el dueño de la base de datos de Recuento. No hace falta contraseña: la imagen oficial de PostgreSQL confía en las conexiones por el socket local, así que la contraseña no aparece en la línea de comandos. Si tu `pg_hba.conf` la pide también en local, pásala por un `.pgpass` temporal en la entrada estándar, como hace `deploy.sh`. No restaures como el superusuario del PostgreSQL compartido (`POSTGRES_USER`): con `--no-owner`, las tablas quedarían a su nombre y la app podría perder el acceso.

## Verificar

En el VPS:

```bash
cd /ruta/del/compose
docker compose ps
docker compose logs --tail 100
curl "http://127.0.0.1:${APP_PORT:-3000}/health"
```

El healthcheck de la app se define en el `Dockerfile`; el Compose lo hereda de la imagen. Solo añade `healthcheck:` en Compose si necesitas sobrescribirlo para un entorno concreto. `APP_PORT` es el puerto publicado en el host; dentro del contenedor Nitro escucha en `3000`. Publícalo solo en `127.0.0.1`, como hace el ejemplo: Docker publica los puertos saltándose el cortafuegos del host, y un cliente que llegue directamente a Nitro se saltaría NGINX y TLS y podría falsear `X-Forwarded-For`, que la app usa para limitar conexiones por IP.

En la web:

- login admin
- subida de banner
- SSE en una votación abierta

## Errores frecuentes

Login falla:

- hay credenciales antiguas en `.env` y no quieres usarlas
- no has hecho `docker login ghcr.io` en la máquina local
- `NUXT_SITE_URL` no coincide con el dominio real
- callback OAuth incorrecta
- `ADMIN_EMAILS` no contiene tu cuenta

`deploy.sh` falla con Compose:

- `COMPOSE_APP_SERVICE` apunta al `container_name` en vez del servicio
- `COMPOSE_DIR` no es el directorio donde está el `docker-compose.yml`
- en un Compose raíz compartido, algún servicio usa un `${IMAGE}` genérico en vez de `${RECUENTO_IMAGE}` y se ejecutó `docker compose up -d` sin acotar al servicio

Los banners desaparecen:

- falta `APP_BANNERS_DIR`
- el bind mount no existe
- permisos incorrectos en el directorio persistente
- el volumen no está montado en `/app/data/banners`

`/health` devuelve 404 públicamente:

- es correcto; debe consultarse de forma local, no a través de NGINX

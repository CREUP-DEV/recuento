# Recuento CREUP — Despliegue

Despliegue recomendado: build local con `deploy.sh`, push a GHCR y actualización remota con `docker compose`.

Archivos de referencia:

- `deploy.sh`
- `docker-compose.production.example.yml`
- `deploy/nginx/recuento.production.example.conf`
- `deploy/nginx/maintenance.html`

Topología: Recuento puede ser un servicio de un Compose raíz que ya aporte PostgreSQL y un contenedor NGINX que hace de proxy y gestiona TLS. `deploy.sh` solo toca el servicio de Recuento, arranca PostgreSQL si está parado (sin recrearlo nunca) y recarga NGINX al final.

## Requisitos

Local:

- Docker con Buildx
- `git`
- `ssh`
- acceso a GHCR
- Node.js 24 o superior, que también usa la comprobación de votación abierta
- `pnpm` (la versión de `packageManager`) con las dependencias instaladas (`pnpm install`): `deploy.sh` ejecuta `pnpm verify` antes del build (`DEPLOY_SKIP_VERIFY=1` se lo salta)
- un árbol de trabajo limpio: `deploy.sh` no despliega si `git status --porcelain --untracked-files=normal` muestra cambios, también archivos sin seguimiento, aunque tu configuración de git tenga `status.showUntrackedFiles=no` (la imagen se construye con todo el árbol). Las notas locales que no quieras versionar van en `.git/info/exclude`. `--allow-dirty` lo permite (ver «Desplegar»)

VPS:

- Docker Engine + Compose
- un Compose con PostgreSQL y un proxy NGINX que gestione TLS (el Compose raíz o una instalación independiente con `docker-compose.production.example.yml`)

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

# Servicio de Recuento en el Compose (por defecto "recuento-app")
COMPOSE_APP_SERVICE=recuento-app

# El PostgreSQL compartido del Compose raíz
COMPOSE_POSTGRES_SERVICE=postgres

# El contenedor NGINX compartido, que se recarga tras recrear la app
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

- `COMPOSE_APP_SERVICE` y `COMPOSE_POSTGRES_SERVICE` son nombres de servicio de Compose, no `container_name`. El valor por defecto de `COMPOSE_APP_SERVICE` es `recuento-app`, el nombre del servicio en `docker-compose.production.example.yml`; si tu Compose lo llama de otra forma (antes el ejemplo usaba `app`), defínelo. Si actualizas una instalación cuyo servicio aún se llama `app`, lee "Actualizar desde el servicio `app`" más abajo.
- `NUXT_SITE_URL` (o `NUXT_DEPLOY_SITE_URL`, si está definida) debe empezar por `https://`: se incrusta en la imagen y de ella salen la callback de Google, las cookies y la comprobación de origen del admin. `deploy.sh` se niega a construir con otra URL, aparte de la comprobación de votación abierta.
- `COMPOSE_DIR` puede apuntar al directorio del proyecto o a un Compose raíz que incluya varios proyectos con `include`.
- En el Compose raíz, `COMPOSE_POSTGRES_SERVICE` es el PostgreSQL de ese Compose: `deploy.sh` solo lo arranca si está parado (`up -d --no-recreate --wait`), y lanza la migración y la app con `--no-deps`, para no recrearlo nunca aunque su configuración haya cambiado. Después espera hasta 150 s a que la app esté `healthy`.
- Todos los `docker compose` del script remoto leen de `/dev/null` (el script llega por la entrada estándar y un `exec` sin eso se comía el resto), y `deploy.sh` termina con error si el lado remoto no llega al final.
- Cuando se usa un Compose raíz compartido, `deploy.sh` opera solo sobre `COMPOSE_APP_SERVICE`; no ejecutes `docker compose up -d` global.
- La imagen se referencia como `${RECUENTO_IMAGE:-…}`, nunca como un `${IMAGE}` genérico, para que no colisione en un `.env` compartido. `deploy.sh` ya exporta `RECUENTO_IMAGE`.
- Si usas PostgreSQL externo, normalmente no necesitas `COMPOSE_POSTGRES_SERVICE`.
- `COMPOSE_NGINX_SERVICE` es el contenedor NGINX compartido: `deploy.sh` lo recarga tras recrear la app si existe en el Compose. El vhost de ejemplo ya resuelve el nombre del servicio en cada petición, así que la recarga es una red de seguridad para otros vhosts que no lo hagan.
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

La app corre como el usuario `1000` y escribe ahí los banners. Si el directorio no existe, Docker lo crea como `root` y todas las subidas fallan; `deploy.sh` lo comprueba antes de migrar o recrear nada y se detiene con el `chown` que falta.

Copia el compose de ejemplo y ajústalo:

```bash
scp docker-compose.production.example.yml usuario@servidor:/ruta/al/proyecto/recuento/docker-compose.yml
```

En el Compose raíz compartido usa solo el servicio `recuento-app`: quita el servicio `postgres` y su volumen (son para una instalación independiente) y haz que `depends_on` apunte al PostgreSQL compartido. El ejemplo limita la app a 512 MB y 1 CPU (`deploy.resources.limits`) y fija `NODE_OPTIONS=--max-old-space-size=384`, alrededor del 75 % del límite, para que V8 libere memoria antes de que el kernel mate el contenedor. Si cambias el límite, ajusta las dos cosas.

### Volumen de PostgreSQL 18

Solo afecta al servicio `postgres` de este repositorio: el de desarrollo (`docker-compose.yml`) y el de una instalación independiente. El PostgreSQL del Compose raíz compartido se gestiona allí.

Las imágenes `postgres:18` guardan los datos en `/var/lib/postgresql/18/docker` y esperan el volumen en `/var/lib/postgresql`. Los ejemplos anteriores lo montaban en `/var/lib/postgresql/data`. Con ese montaje, según la versión de la imagen, el contenedor no arranca («there appears to be PostgreSQL data in…») o arranca y guarda los datos en un **volumen anónimo**, con `recuento_postgres_data` vacío. Una instalación nueva no tiene que hacer nada más.

Si ya tienes datos, haz esto **antes** de cambiar el montaje. Hasta comprobar la restauración, no ejecutes `docker compose down` (el contenedor nuevo ya no usaría el volumen anónimo), `down -v`, `up -V` ni `docker volume prune`.

1. Con el Compose antiguo y el contenedor en marcha, mira dónde están los datos y apunta el nombre de los volúmenes:

   ```bash
   docker compose exec postgres psql -U usuario -d recuento -c "SHOW data_directory"
   docker inspect recuento-postgres --format "{{json .Mounts}}"
   ```

   Si no arranca porque el volumen es de una versión anterior (17 o menos), arráncalo con la imagen de esa versión y el montaje antiguo para hacer la copia: la 18 no puede leer esos archivos.

2. Para la app (en local, `pnpm dev`; en producción, `docker compose stop recuento-app`), copia la base de datos fuera del contenedor y comprueba que la copia se puede leer:

   ```bash
   docker compose exec postgres pg_dump -U usuario -d recuento --format=custom --file=/tmp/recuento.dump
   docker compose exec postgres pg_restore --list /tmp/recuento.dump
   docker compose cp postgres:/tmp/recuento.dump ./recuento.dump
   ```

   No sigas si algún comando falla o la lista no contiene las tablas de Recuento. Guarda el archivo fuera del repositorio: contiene datos reales.

3. Cambia el montaje a `/var/lib/postgresql` y usa un volumen con **otro nombre** (por ejemplo `recuento_postgres_data_v18`, en el servicio y en `volumes:`). Así el volumen antiguo queda intacto para volver atrás.

4. Arranca PostgreSQL con el volumen nuevo, vacío, y restaura:

   ```bash
   docker compose up -d --wait postgres
   docker compose cp ./recuento.dump postgres:/tmp/recuento.dump
   docker compose exec postgres pg_restore --single-transaction --exit-on-error --no-owner -U usuario -d recuento /tmp/recuento.dump
   ```

5. Repite `SHOW data_directory` (debe dar `/var/lib/postgresql/18/docker`), arranca la app y comprueba eventos, votaciones y recuentos. Conserva la copia y los volúmenes antiguos hasta estar seguro; bórralos después a mano y por su nombre.

`usuario` y `recuento` son `POSTGRES_USER` y `POSTGRES_DB`. Los comandos no usan redirecciones, así que también valen en PowerShell, que puede estropear un volcado binario.

### Actualizar desde el servicio `app`

Hasta ahora el ejemplo llamaba `app` al servicio, con el mismo `container_name: recuento-app`. Si cambias el nombre del servicio en una instalación que ya corre, el contenedor viejo (servicio `app`) sigue ocupando el nombre `recuento-app` y `docker compose up -d recuento-app` falla. Elige una de dos:

- Mantén el servicio con el nombre `app` en tu Compose y pon `COMPOSE_APP_SERVICE=app` en el `.env` local.
- O cambia al nombre nuevo y, fuera de una votación (la app queda caída hasta que termine el despliegue), borra una vez en el VPS el contenedor viejo por su nombre y despliega:

  ```bash
  docker rm -f recuento-app
  ```

  Bórralo por nombre de contenedor: con el Compose nuevo, `docker compose stop app` ya no encuentra el servicio. No uses `docker compose up -d --remove-orphans`: en el Compose raíz compartido es un `up` global.

`deploy.sh` lo comprueba antes de descargar la imagen, hacer la copia o migrar (y antes de recrear en un rollback): si el contenedor con el `container_name` de la app pertenece a otro servicio, se detiene sin tocar nada y muestra estas dos salidas.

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
COMPOSE_APP_SERVICE=recuento-app
COMPOSE_POSTGRES_SERVICE=postgres
COMPOSE_NGINX_SERVICE=nginx
```

Opcionales:

```env
NUXT_UMAMI_HOST=https://umami.example.com
NUXT_UMAMI_ID=<site-id>
NUXT_CSP_REPORT_URI=https://recuento.creup.es/api/csp/report
SESSION_REVOKE_TOKEN=<token propio de esta app, openssl rand -base64 32>
```

`SESSION_REVOKE_TOKEN` abre `POST /api/internal/sessions/revoke`, con el que la Intranet cierra de golpe las sesiones de una cuenta. Sin la variable, o con menos de 32 caracteres, responde 503. La llamada va por la red de Docker (`http://creup-recuento-app:3000`); NGINX responde 404 a `/api/internal/` desde fuera.

```bash
curl -X POST http://creup-recuento-app:3000/api/internal/sessions/revoke \
  -H "Authorization: Bearer $SESSION_REVOKE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"google_sub":"<identificador de Google>"}'
```

Responde `{"matched":true}` si la cuenta había entrado alguna vez y `{"matched":false}` si no.

## Cuentas de Google

Cada acceso queda ligado al identificador de la cuenta de Google (`admin_access.google_sub`) la primera vez que esa cuenta entra. Desde entonces manda el identificador y no la dirección:

- **Cuenta renombrada en Google:** entra igual, y Accesos pasa a mostrar la dirección nueva.
- **Cuenta borrada y creada otra vez con la misma dirección:** no entra (`identity_conflict`) hasta que alguien pulse «Volver a vincular» en Accesos.
- **Dos cuentas que intercambian sus direcciones:** no entra ninguna. Pulsa «Volver a vincular» en las dos entradas antes de que vuelvan a entrar.
- **Dirección nueva añadida en Accesos antes de renombrar la cuenta:** al entrar, las dos entradas se unen en la nueva. Si la nueva está desactivada, la cuenta no entra.
- **Direcciones de `ADMIN_EMAILS`:** entran siempre, también recreadas. Si se renombra una, hay que cambiarla también en la variable.

Antes de desplegar esta versión por primera vez, comprueba que no hay usuarios unidos a dos cuentas de Google. Si los hay, no podrán entrar hasta que se vuelvan a vincular:

```sql
SELECT COUNT(*) FROM (SELECT user_id FROM accounts WHERE provider_id = 'google' GROUP BY user_id HAVING COUNT(*) > 1) d;
```

## Google OAuth

En Google Cloud:

- `Authorized JavaScript origins`: `https://recuento.creup.es`
- `Authorized redirect URIs`: `https://recuento.creup.es/api/auth/callback/google`

## NGINX

El proxy es el contenedor NGINX del Compose raíz compartido. Usa `deploy/nginx/recuento.production.example.conf` como vhost de Recuento en ese contenedor: llega a la app por la red de Compose con el nombre del servicio (`recuento-app:3000`), no por `127.0.0.1`, que dentro del contenedor es el propio NGINX.

Puntos obligatorios:

- un bloque `upstream` con `resolver 127.0.0.11` (el DNS interno de Docker) y `server recuento-app:3000 resolve` (NGINX 1.27.3 o posterior): NGINX resuelve el nombre mientras funciona, así que arranca aunque la app esté parada y sigue a la IP nueva cuando un despliegue recrea el contenedor, y mantiene un pool `keepalive` de conexiones a la app. Si el contenedor no se llama `recuento-app`, cambia la línea `server`
- `X-Forwarded-For $remote_addr`
- `Host $host` y `X-Forwarded-Proto $scheme`: la comprobación de origen de las mutaciones de admin compara la cabecera `Origin` con la URL que reconstruye a partir de ellas; sin ellas, cada +1/-1 de la Mesa responde 403
- `proxy_set_header Connection ""`: lo necesita el pool `keepalive` (no hay WebSocket, así que tampoco `Upgrade`)
- `proxy_buffering off` y `gzip off` para `/api/sse/`; `gzip` para JSON, JS, CSS y SVG en el resto
- bloquear `/health` (responde 404)
- servir la app en HTTPS

Mientras la app no responde (un despliegue, un reinicio), NGINX devuelve 502/504 y, con `error_page ... =503`, sirve en su lugar `deploy/nginx/maintenance.html` como 503 con `Retry-After: 30`. Tiene que ser 503: un proxy o CDN delante del servidor (Cloudflare, por ejemplo) puede cambiar un 502 o 504 del origen por su propia página de error, pero deja pasar un 503. Es una página estática en español e inglés que se recarga sola. Móntala en el contenedor NGINX en la ruta del `alias` del bloque `location = /recuento-maintenance.html`. Las respuestas 503 de la propia app pasan sin cambios, porque `proxy_intercept_errors` sigue desactivado.

Certificados: los gestiona ese NGINX. Las rutas de `ssl_certificate` y `ssl_certificate_key` del ejemplo (`/etc/nginx/certs/recuento.creup.es/…`) son un marcador: cámbialas por la ruta donde ese contenedor monta los certificados de `recuento.creup.es`, y da de alta el dominio en la herramienta que use para emitirlos y renovarlos.

Instalación típica: copia el vhost (y la página de mantenimiento) a la carpeta que el contenedor NGINX monta para su configuración, comprueba la sintaxis y recarga:

```bash
scp deploy/nginx/recuento.production.example.conf usuario@servidor:/ruta/del/compose/<config-nginx>/recuento.conf
scp deploy/nginx/maintenance.html usuario@servidor:/ruta/del/compose/<html-nginx>/recuento/maintenance.html
ssh usuario@servidor
cd /ruta/del/compose
docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload
```

## Desplegar

```bash
bash ./deploy.sh
```

Con cambios sin commit (una urgencia, una prueba):

```bash
bash ./deploy.sh --allow-dirty
```

Esa imagen se etiqueta `<sha>-dirty-<fecha UTC>` (por ejemplo `4fa1da1-dirty-20261206T101500Z`) y no mueve `:latest`: la etiqueta `<sha>` solo nombra siempre ese commit tal cual. `--allow-dirty` no vale con `--rollback`.

El script:

1. comprueba que la URL del sitio que se incrusta en la imagen (`NUXT_DEPLOY_SITE_URL` o `NUXT_SITE_URL`) empiece por `https://` y que el árbol de trabajo esté limpio (o que se haya pasado `--allow-dirty`); si no, termina antes de nada más
2. ejecuta `pnpm verify` (lint, formato, tipos y tests) sobre el árbol de trabajo con el que se construye la imagen; si falla, no despliega (`DEPLOY_SKIP_VERIFY=1` se lo salta)
3. comprueba en `NUXT_DEPLOY_SITE_URL/api/votes/active` (o `NUXT_SITE_URL` si la primera no está definida) que no haya una votación abierta (ver más abajo)
4. construye la imagen en local
5. publica la imagen en GHCR usando la sesión actual de Docker o un login explícito si `GHCR_LOGIN=true`, con la etiqueta `<sha>` y `:latest` (con `--allow-dirty`, solo `<sha>-dirty-<fecha UTC>`)
6. vuelve a comprobar que no haya una votación abierta, porque el build tarda minutos
7. conecta por SSH
8. comprueba que el `container_name` de la app no lo tenga un contenedor de otro servicio (ver «Actualizar desde el servicio `app`»); si lo tiene, se detiene sin tocar nada. Después hace `docker compose pull` solo del servicio app
9. comprueba, con un contenedor desechable de la imagen nueva, que el usuario de la app (uid `1000`) puede escribir en `APP_BANNERS_DIR`; si no, se detiene antes de migrar e indica el `chown`. Si `APP_BANNERS_DIR` no está definida o no es un montaje, avisa: los banners se perderían al recrear el contenedor
10. si las migraciones están activadas: vuelca la base de datos (`DEPLOY_DB_BACKUP`) y después migra; si el volcado falla o sale vacío, no migra ni despliega
11. apunta en `.recuento-previous-image` la imagen que estaba en marcha, fijada por su digest del registro (`…/recuento@sha256:…`) para que una etiqueta movida, como `:latest`, no apunte a la build nueva. Solo si estaba `healthy` (o no tiene healthcheck); si no, conserva el destino de rollback anterior, para que arreglar un despliegue fallido sin volver atrás no convierta la imagen rota en el destino
12. recrea solo el servicio app y espera a que esté `healthy`
13. recarga el NGINX compartido si `COMPOSE_NGINX_SERVICE` existe en el Compose
14. borra imágenes antiguas de `IMAGE_NAME` en el VPS, conservando `DEPLOY_IMAGE_RETENTION`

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

El rollback no construye nada: usa esa imagen si sigue en el VPS, así que funciona aunque GHCR no responda; si ya no está (por ejemplo, la borró la limpieza de `DEPLOY_IMAGE_RETENTION`), la descarga, y entonces sí necesita GHCR y credenciales válidas. Después comprueba el directorio de banners como un despliegue (pero si falla, solo avisa y sigue: volver atrás importa más que las subidas), recrea solo el servicio app, espera a que esté `healthy`, la persiste en `RECUENTO_IMAGE` y recarga NGINX. Si un despliegue no llega a `healthy`, el propio script indica el comando de rollback.

**El rollback no revierte migraciones.** Una imagen anterior solo funciona si las migraciones aplicadas después son compatibles hacia atrás (columnas o tablas nuevas, nunca renombrados ni borrados). Si no lo son, restaura la copia previa.

Cada despliegue que migra vuelca antes la base de datos con `pg_dump --format=custom` en `COMPOSE_DIR/DEPLOY_DB_BACKUP_DIR` (por defecto `backups/recuento/recuento-<fecha UTC>-before-<tag>.dump`, con permisos `600`). Se conservan las `DEPLOY_DB_BACKUP_RETENTION` más recientes (`0` las conserva todas). Usa la `DATABASE_URL` de la propia app y el `pg_dump` del servicio `COMPOSE_POSTGRES_SERVICE`; la contraseña pasa por un `.pgpass` temporal dentro del contenedor, nunca por la línea de comandos (visible con `ps` en el VPS). Si el volcado falla o sale vacío, no migra ni despliega. Con PostgreSQL externo (sin ese servicio) avisa y migra sin copia, así que haz tú la copia antes de migraciones arriesgadas. `DEPLOY_DB_BACKUP=false` la desactiva.

Restaurar una copia (sustituye el contenido de la base de datos de Recuento; para la app antes y vuelve a arrancarla después):

```bash
cd /ruta/del/compose
docker compose stop recuento-app
# 1. Vacía la base de datos de Recuento, también lo que crearon migraciones posteriores a la copia
docker compose exec -T postgres psql -U usuario -d recuento --no-password -v ON_ERROR_STOP=1 -c "BEGIN; DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public; COMMIT;"
# 2. Restaura todo o nada
docker compose exec -T postgres pg_restore --single-transaction --exit-on-error --no-owner --no-password -U usuario -d recuento < backups/recuento/recuento-<fecha>-before-<tag>.dump
docker compose up -d --no-deps recuento-app
```

`usuario` y `recuento` son el usuario y la base de datos de la `DATABASE_URL` de Recuento, y `recuento-app` y `postgres` los servicios de tu Compose.

No uses `pg_restore --clean`: solo borra los objetos que están en la copia, así que las tablas, tipos o secuencias que creó una migración posterior sobreviven, una clave foránea hacia una tabla de la copia hace fallar su borrado, y `drizzle.__drizzle_migrations` vuelve atrás, de modo que el siguiente despliegue falla con `already exists`. Por eso el paso 1 vacía los esquemas `public` y `drizzle` y el paso 2 restaura sin `--clean`. `--single-transaction` hace que la restauración sea todo o nada: si `pg_restore` termina con error, la base de datos queda vacía; no arranques la app, corrige el problema y repite los dos pasos. Si el paso 1 falla por permisos, no se ha borrado nada: ejecútalo como el dueño de la base de datos de Recuento. No hace falta contraseña: la imagen oficial de PostgreSQL confía en las conexiones por el socket local, así que la contraseña no aparece en la línea de comandos. Si tu `pg_hba.conf` la pide también en local, pásala por un `.pgpass` temporal en la entrada estándar, como hace `deploy.sh`. No restaures como el superusuario del PostgreSQL compartido (`POSTGRES_USER`): con `--no-owner`, las tablas quedarían a su nombre y la app podría perder el acceso.

## Verificar

En el VPS:

```bash
cd /ruta/del/compose
docker compose ps
docker compose logs --tail 100
curl "http://127.0.0.1:${APP_PORT:-3000}/health"
```

El healthcheck de la app se define en el `Dockerfile`; el Compose lo hereda de la imagen. Solo añade `healthcheck:` en Compose si necesitas sobrescribirlo para un entorno concreto. `APP_PORT` es el puerto publicado en el host; dentro del contenedor Nitro escucha en `3000`. Publícalo solo en `127.0.0.1`, como hace el ejemplo: Docker publica los puertos saltándose el cortafuegos del host, y un cliente que llegue directamente a Nitro se saltaría NGINX y TLS y podría falsear `X-Forwarded-For`, que la app usa para limitar conexiones por IP. Ese límite de conexiones en directo es de 500 por IP y 3000 en total (una por pestaña abierta); si una sala grande lo alcanza, súbelo con `SSE_MAX_CONNECTIONS_PER_IP` y `SSE_MAX_CONNECTIONS` en `.env` y recrea el contenedor.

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

- `COMPOSE_APP_SERVICE` apunta al `container_name` en vez del servicio, o no está definida y el servicio no se llama `recuento-app`
- se detiene diciendo que el contenedor `recuento-app` pertenece al servicio `app`: el Compose cambió el nombre del servicio y el contenedor viejo sigue en marcha (ver «Actualizar desde el servicio `app`»)
- se detiene en «Check the banners directory»: el directorio del host montado en `/app/data/banners` no es del uid `1000` (`sudo chown -R 1000:1000 <directorio>`)
- `COMPOSE_DIR` no es el directorio donde está el `docker-compose.yml`
- en un Compose raíz compartido, algún servicio usa un `${IMAGE}` genérico en vez de `${RECUENTO_IMAGE}` y se ejecutó `docker compose up -d` sin acotar al servicio

Los banners desaparecen:

- falta `APP_BANNERS_DIR`
- el bind mount no existe
- permisos incorrectos en el directorio persistente
- el volumen no está montado en `/app/data/banners`

`/health` devuelve 404 públicamente:

- es correcto; debe consultarse de forma local, no a través de NGINX

`deploy.sh` se niega a desplegar:

- «the working tree differs from HEAD»: haz commit, mueve las notas locales a `.git/info/exclude` o usa `--allow-dirty`
- «must start with https://»: `NUXT_SITE_URL` (o `NUXT_DEPLOY_SITE_URL`) no es la URL pública HTTPS

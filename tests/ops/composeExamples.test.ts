import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

// PostgreSQL 18 images keep the data under /var/lib/postgresql/18/docker: with
// the volume on .../data they refuse to start or use an anonymous volume.
it.each(['docker-compose.yml', 'docker-compose.production.example.yml'])(
  '%s mounts the PostgreSQL volume where version 18 keeps its data',
  (path) => {
    const compose = readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')
    expect(compose).toContain('image: postgres:18-alpine')
    expect(compose).toMatch(/- recuento_postgres_data:\/var\/lib\/postgresql\r?\n/)
  }
)

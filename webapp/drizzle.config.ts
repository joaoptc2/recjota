import { defineConfig } from 'drizzle-kit';

// Usado por `npm run db:generate` (gera SQL em drizzle/ a partir do schema).
// As migrations são aplicadas por `npm run db:migrate`, pelos testes e pelo
// entrypoint do container — sempre com a mesma tabela de controle abaixo.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema/index.ts',
  out: './drizzle',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/recjota',
  },
  migrations: {
    schema: 'drizzle',
    table: '__drizzle_migrations',
  },
  strict: true,
  verbose: true,
});

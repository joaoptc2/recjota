// Fora do Docker, o `next dev` lê o .env sozinho; este preload faz os comandos
// via tsx (worker, db:migrate, db:seed, create-owner) lerem o mesmo arquivo,
// para web e worker usarem a mesma APP_KEY, o mesmo banco etc. Sem .env valem
// os padrões de desenvolvimento de src/server/lib/env.ts. Variável já definida
// no ambiente não é sobrescrita. Testes e e2e não passam por aqui.
// Uso: tsx --import ./scripts/load-dotenv.mjs arquivo.ts
import { existsSync } from 'node:fs';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

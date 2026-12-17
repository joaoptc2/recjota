import pino from 'pino';
import { closeDb } from '@/server/db/client';
import { closeQueues } from '@/server/jobs/queues';
import { buildLogger } from '@/server/lib/logger';
import { runCli, terminalAsk } from '@/server/modules/cli/commands';

/**
 * CLI de manutenção no container (ARQUITETURA §31): o equivalente ao console /manutencao e aos
 * comandos Artisan do Laravel. Só delega: os comandos estão em `src/server/modules/cli`.
 *
 *   node /app/worker/dist/cli.js ajuda
 *   docker compose exec worker node /app/worker/dist/cli.js reports:monthly --mes=2026-11
 *   npm run cli -- queue:failed
 *
 * O log dos casos de uso vai para o stderr (só avisos e erros, já mascarados); a saída do comando,
 * para o stdout.
 */
const logger = buildLogger(
  { level: process.env.LOG_LEVEL?.trim() || 'warn' },
  pino.destination({ dest: 2, sync: true }),
);

runCli(
  process.argv.slice(2),
  {
    out: (text) => process.stdout.write(`${text}\n`),
    err: (text) => process.stderr.write(`${text}\n`),
    ask: terminalAsk(),
  },
  { now: () => new Date(), logger },
)
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write(
      'A CLI parou por um erro inesperado. Confira se o banco e o Redis estão no ar (docker compose ps) e tente de novo.\n',
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([closeQueues(), closeDb()]);
  });

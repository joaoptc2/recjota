import { closeQueues } from '@/server/jobs/queues';
import { importCommand } from '@/server/modules/import/command';

/**
 * Importação dos dados do Laravel (ARQUITETURA §31). Só delega: a validação dos argumentos e a
 * importação estão em `src/server/modules/import`.
 *
 *   npm run import:laravel -- --simular --arquivos=/caminho/storage/app
 *   node /app/worker/dist/import-laravel.js --arquivos=/import/storage-app
 *   node /app/worker/dist/import-laravel.js --so-arquivos --arquivos=/import/storage-app
 *   node /app/worker/dist/import-laravel.js --ajuda
 *
 * A conexão com o Redis (limpeza do cache da marca depois do commit) fecha no fim, para o processo
 * terminar.
 */
importCommand(process.argv.slice(2), {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
})
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write(
      'A importação parou por um erro inesperado antes do relatório. Nada foi confirmado no banco do webapp; rode de novo com --simular para ver o que falta.\n',
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeQueues().catch(() => undefined);
  });

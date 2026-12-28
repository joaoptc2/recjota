import { connection } from 'next/server';
import { checkHealth } from '@/server/lib/health';

/**
 * Verificação de vida do container (healthcheck e `depends_on` do docker-compose.yml, ARQUITETURA
 * §12 e §29): 200 `{status:'ok'}` com Postgres e Redis respondendo; senão 503 `{status:'degraded',
 * checks}`. **Não** olha o batimento do worker: com o worker parado o web continua "healthy" (sem
 * reinício em laço e sem travar a subida do worker, que depende do web). A saúde completa, com o
 * batimento e o disco, é o `/api/health`.
 */
export async function GET() {
  await connection();
  const report = await checkHealth();
  const headers = { 'Cache-Control': 'no-store' };
  if (report.status === 'ok') {
    return Response.json({ status: 'ok' }, { headers });
  }
  return Response.json(report, { status: 503, headers });
}

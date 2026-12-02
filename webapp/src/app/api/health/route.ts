import { connection } from 'next/server';
import { checkHealth } from '@/server/lib/health';

/**
 * Healthcheck do container (docker-compose.yml): 200 `{status:'ok'}` com
 * Postgres e Redis respondendo; senão 503 `{status:'degraded', checks}`.
 * O batimento do worker entra com a tela de saúde (Fase D).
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

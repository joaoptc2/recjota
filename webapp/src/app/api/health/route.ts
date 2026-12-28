import { connection } from 'next/server';
import { checkSystemHealth } from '@/server/modules/system/health';

/**
 * Saúde completa (o `/health` do Laravel, `HealthController`; ARQUITETURA §29): banco, disco
 * gravável, batimento do worker e Redis, com `status` "ok" ou "degraded" (503) e `checked_at`.
 * Público, sem dado de cliente e com detalhe curto. Para monitoramento externo; o healthcheck do
 * Docker usa `/api/health/live`, que não depende do worker.
 */
export async function GET() {
  await connection();
  const report = await checkSystemHealth();
  return Response.json(report, {
    status: report.status === 'ok' ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}

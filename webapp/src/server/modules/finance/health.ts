import 'server-only';
import { eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { systemHeartbeats } from '@/server/db/schema';
import { FINANCE_HEARTBEAT_NAME } from '@/shared/rules/finance-daily';

/**
 * O batimento `financeiro` da Saúde do sistema (ESPEC-FASES-2-4, A.17; passo F4-9): a última
 * execução da rotina `financeiro-diario`, a situação (`ok`, `divergencia`, `parcial`) e o resumo
 * (só contagens, nunca nome de cliente). Sem escopo de cliente: só quem vê a Saúde lê, e nada aqui
 * cita cliente. Sem batimento (a rotina nunca rodou neste servidor) → `null`.
 */
export interface FinanceHealth {
  lastRunAt: Date | null;
  lastStatus: string;
  lastMessage: string | null;
}

export async function readFinanceHealth(): Promise<FinanceHealth | null> {
  const [row] = await getDb()
    .select({
      lastRunAt: systemHeartbeats.lastRunAt,
      lastStatus: systemHeartbeats.lastStatus,
      lastMessage: systemHeartbeats.lastMessage,
    })
    .from(systemHeartbeats)
    .where(eq(systemHeartbeats.name, FINANCE_HEARTBEAT_NAME))
    .limit(1);
  return row ?? null;
}

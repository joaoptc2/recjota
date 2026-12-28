import 'server-only';
import { and, count, eq, inArray, lt } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import {
  contractVersions,
  quoteAcceptances,
  quoteVersions,
  systemHeartbeats,
} from '@/server/db/schema';
import { CommercialPdfStatus } from '@/shared/enums';
import {
  COMMERCIAL_PDF_STUCK_MINUTES,
  EXPIRE_QUOTES_HEARTBEAT_NAME,
  REMIND_COMMERCIAL_HEARTBEAT_NAME,
} from '@/shared/rules/commercial/routines';

/**
 * Números da linha "Documentos comerciais" da Saúde do sistema (ESPEC-FASES-2-4, A.17; passo C8):
 * os PDFs com falha e os presos (`pending` há mais de 10 min: o job pode ter se perdido) nas quatro
 * colunas de PDF do comercial (versão do orçamento, comprovante do aceite, versão do contrato e PDF
 * final assinado), e a última execução das rotinas `expirar-orcamentos` e `lembrar-comercial`.
 *
 * Sem escopo de cliente: a linha só aparece para quem vê a Saúde (`SystemHeartbeatPolicy::viewAny`,
 * agência com `settings.manage`, que alcança todos os clientes e os orçamentos de contato), e só
 * conta — nenhum nome sai daqui.
 */
export interface CommercialHealth {
  failedPdfs: number;
  stuckPdfs: number;
  expireLastRunAt: Date | null;
  remindLastRunAt: Date | null;
}

async function total(query: Promise<{ total: number }[]>): Promise<number> {
  const [row] = await query;
  return Number(row?.total ?? 0);
}

export async function readCommercialHealth(now: Date = new Date()): Promise<CommercialHealth> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - COMMERCIAL_PDF_STUCK_MINUTES * 60_000);
  const failed = CommercialPdfStatus.Failed;
  const pending = CommercialPdfStatus.Pending;
  const counts = await Promise.all([
    total(
      db.select({ total: count() }).from(quoteVersions).where(eq(quoteVersions.pdfStatus, failed)),
    ),
    total(
      db
        .select({ total: count() })
        .from(quoteAcceptances)
        .where(eq(quoteAcceptances.receiptPdfStatus, failed)),
    ),
    total(
      db
        .select({ total: count() })
        .from(contractVersions)
        .where(eq(contractVersions.pdfStatus, failed)),
    ),
    total(
      db
        .select({ total: count() })
        .from(contractVersions)
        .where(eq(contractVersions.finalPdfStatus, failed)),
    ),
    total(
      db
        .select({ total: count() })
        .from(quoteVersions)
        .where(and(eq(quoteVersions.pdfStatus, pending), lt(quoteVersions.updatedAt, cutoff))),
    ),
    total(
      db
        .select({ total: count() })
        .from(quoteAcceptances)
        .where(
          and(
            eq(quoteAcceptances.receiptPdfStatus, pending),
            lt(quoteAcceptances.createdAt, cutoff),
          ),
        ),
    ),
    total(
      db
        .select({ total: count() })
        .from(contractVersions)
        .where(
          and(eq(contractVersions.pdfStatus, pending), lt(contractVersions.updatedAt, cutoff)),
        ),
    ),
    total(
      db
        .select({ total: count() })
        .from(contractVersions)
        .where(
          and(eq(contractVersions.finalPdfStatus, pending), lt(contractVersions.updatedAt, cutoff)),
        ),
    ),
  ]);
  const beats = await db
    .select({ name: systemHeartbeats.name, lastRunAt: systemHeartbeats.lastRunAt })
    .from(systemHeartbeats)
    .where(
      inArray(systemHeartbeats.name, [
        EXPIRE_QUOTES_HEARTBEAT_NAME,
        REMIND_COMMERCIAL_HEARTBEAT_NAME,
      ]),
    );
  const lastRun = (name: string) => beats.find((row) => row.name === name)?.lastRunAt ?? null;
  return {
    failedPdfs: counts.slice(0, 4).reduce((sum, value) => sum + value, 0),
    stuckPdfs: counts.slice(4).reduce((sum, value) => sum + value, 0),
    expireLastRunAt: lastRun(EXPIRE_QUOTES_HEARTBEAT_NAME),
    remindLastRunAt: lastRun(REMIND_COMMERCIAL_HEARTBEAT_NAME),
  };
}

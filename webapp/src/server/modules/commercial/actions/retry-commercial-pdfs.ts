import 'server-only';
import { and, asc, eq, lt, or } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { contractVersions, quoteAcceptances, quoteVersions } from '@/server/db/schema';
import { enqueue, type JobData, JobName, jobIdFor } from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import { CommercialPdfStatus } from '@/shared/enums';
import {
  COMMERCIAL_HEALTH_TEXT,
  COMMERCIAL_PDF_RETRY_LIMIT,
  COMMERCIAL_PDF_STUCK_MINUTES,
} from '@/shared/rules/commercial/routines';

/**
 * "Gerar PDF de novo" da linha "Documentos comerciais" da Saúde do sistema (ESPEC-FASES-2-4, A.17;
 * passo C8): devolve à fila os PDFs do comercial com falha e os presos (`pending` há mais de 10
 * min), até 50 por clique. O com falha volta a `pending` antes (condicional: o que outro clique ou o
 * "Tentar de novo" da lista já reabriu não conta duas vezes); o preso só é reenfileirado. O job é
 * idempotente (`ready` com arquivo sai sem refazer) e o `jobId` leva a hora: dois cliques seguidos
 * no mesmo PDF geram no máximo um PDF a mais, nunca um errado.
 *
 * Quem pode: quem pode tentar de novo na Saúde (`settings` create, owner e admin).
 */

type RenderData = JobData<typeof JobName.RenderCommercialPdf>;

const log = createLogger({ component: 'commercial-pdf-retry' });

export interface RetryCommercialPdfsResult {
  queued: number;
  message: string;
}

async function pickTargets(now: Date): Promise<RenderData[]> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - COMMERCIAL_PDF_STUCK_MINUTES * 60_000);
  const failed = CommercialPdfStatus.Failed;
  const pending = CommercialPdfStatus.Pending;
  const limit = COMMERCIAL_PDF_RETRY_LIMIT;
  const targets: RenderData[] = [];
  const versions = await db
    .select({ id: quoteVersions.id })
    .from(quoteVersions)
    .where(
      or(
        eq(quoteVersions.pdfStatus, failed),
        and(eq(quoteVersions.pdfStatus, pending), lt(quoteVersions.updatedAt, cutoff)),
      ),
    )
    .orderBy(asc(quoteVersions.id))
    .limit(limit);
  targets.push(...versions.map((row) => ({ kind: 'quote_version' as const, id: row.id })));
  const receipts = await db
    .select({ id: quoteAcceptances.id })
    .from(quoteAcceptances)
    .where(
      or(
        eq(quoteAcceptances.receiptPdfStatus, failed),
        and(eq(quoteAcceptances.receiptPdfStatus, pending), lt(quoteAcceptances.createdAt, cutoff)),
      ),
    )
    .orderBy(asc(quoteAcceptances.id))
    .limit(limit);
  targets.push(...receipts.map((row) => ({ kind: 'quote_receipt' as const, id: row.id })));
  const contractPdfs = await db
    .select({ id: contractVersions.id })
    .from(contractVersions)
    .where(
      or(
        eq(contractVersions.pdfStatus, failed),
        and(eq(contractVersions.pdfStatus, pending), lt(contractVersions.updatedAt, cutoff)),
      ),
    )
    .orderBy(asc(contractVersions.id))
    .limit(limit);
  targets.push(...contractPdfs.map((row) => ({ kind: 'contract_version' as const, id: row.id })));
  const finals = await db
    .select({ id: contractVersions.id })
    .from(contractVersions)
    .where(
      or(
        eq(contractVersions.finalPdfStatus, failed),
        and(eq(contractVersions.finalPdfStatus, pending), lt(contractVersions.updatedAt, cutoff)),
      ),
    )
    .orderBy(asc(contractVersions.id))
    .limit(limit);
  targets.push(...finals.map((row) => ({ kind: 'contract_final' as const, id: row.id })));
  return targets.slice(0, limit);
}

/** Volta o PDF com falha para `pending` (o preso já está). */
async function reopen(target: RenderData): Promise<void> {
  const db = getDb();
  const failed = CommercialPdfStatus.Failed;
  const pending = CommercialPdfStatus.Pending;
  switch (target.kind) {
    case 'quote_version':
      await db
        .update(quoteVersions)
        .set({ pdfStatus: pending, pdfError: null })
        .where(and(eq(quoteVersions.id, target.id), eq(quoteVersions.pdfStatus, failed)));
      return;
    case 'quote_receipt':
      await db
        .update(quoteAcceptances)
        .set({ receiptPdfStatus: pending })
        .where(
          and(eq(quoteAcceptances.id, target.id), eq(quoteAcceptances.receiptPdfStatus, failed)),
        );
      return;
    case 'contract_version':
      await db
        .update(contractVersions)
        .set({ pdfStatus: pending, pdfError: null })
        .where(and(eq(contractVersions.id, target.id), eq(contractVersions.pdfStatus, failed)));
      return;
    case 'contract_final':
      await db
        .update(contractVersions)
        .set({ finalPdfStatus: pending, finalPdfError: null })
        .where(
          and(eq(contractVersions.id, target.id), eq(contractVersions.finalPdfStatus, failed)),
        );
      return;
  }
}

export async function retryCommercialPdfs(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<RetryCommercialPdfsResult> {
  assertCan(ctx, settingPolicy, 'create');
  const targets = await pickTargets(now);
  let queued = 0;
  let queueDown = false;
  const stamp = Date.now();
  for (const target of targets) {
    await reopen(target);
    try {
      await enqueue(JobName.RenderCommercialPdf, target, {
        jobId: jobIdFor(JobName.RenderCommercialPdf, target.kind, target.id, stamp),
        priority: REPORT_JOB_PRIORITY.onDemand,
      });
      queued += 1;
    } catch (error) {
      queueDown = true;
      log.warn(
        { err: error, pdf: target.kind, id: target.id },
        'PDF do comercial não voltou à fila',
      );
      break;
    }
  }
  log.info({ queued, total: targets.length }, 'Saúde: PDFs do comercial devolvidos à fila');
  return {
    queued,
    message: queueDown
      ? COMMERCIAL_HEALTH_TEXT.retryQueueDown
      : COMMERCIAL_HEALTH_TEXT.retried(queued),
  };
}

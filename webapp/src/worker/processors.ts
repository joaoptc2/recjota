import 'server-only';
import type { Job } from 'bullmq';
import { runSessionCleanup } from '@/server/auth/session-cleanup';
import { type JobData, JobName } from '@/server/jobs/queues';
import { INSTAGRAM_ROUTINE_DISABLED_LOG, instagramEnabled } from '@/server/lib/features';
import type { Logger } from '@/server/lib/logger';
import { processSendMail } from '@/server/mail/processor';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { runCloudImport } from '@/server/modules/cloud/import';
import { refreshCloudTokens } from '@/server/modules/cloud/token-refresh';
import { renderCommercialPdf } from '@/server/modules/commercial/pdf-job';
import { runCommercialReminders, runExpireQuotes } from '@/server/modules/commercial/routines';
import { runFinanceDaily } from '@/server/modules/finance/daily';
import { dispatchFinanceReminders } from '@/server/modules/finance/reminders';
import { buildGalleryZip } from '@/server/modules/galleries/downloads';
import { generateGalleryProof } from '@/server/modules/galleries/proofs';
import { runGalleryCleanup, runGalleryRoutines } from '@/server/modules/galleries/routines';
import { refreshInstagramTokens } from '@/server/modules/instagram/token-refresh';
import { processInstagramWebhook } from '@/server/modules/instagram/webhook';
import { withoutLinesIfClientErased } from '@/server/modules/lgpd/erase';
import { cleanupTemporaryMedia, generateMediaDerivatives } from '@/server/modules/media/jobs';
import {
  dispatchAccountMetrics,
  dispatchPostMetrics,
  syncAccountMetrics,
  syncPostMetrics,
} from '@/server/modules/metrics/collection';
import { checkContainers, dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  defaultEngineDeps,
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { runGenerateMonthlyReport } from '@/server/modules/reports/generation';
import { dispatchMonthlyReports } from '@/server/modules/reports/monthly';
import { runHeartbeat } from '@/server/modules/system/heartbeat';
import { runLogRetention } from '@/server/modules/system/retention';
import { processPasswordResetRequest } from '@/server/modules/users/actions/request-password-reset';
import { processSendPush } from '@/server/push/processor';

/**
 * Registro de processadores do worker: nome do job → função que o executa.
 * O payload já chega validado pelo schema zod do job (src/server/jobs/queues.ts).
 * Processadores devem ser idempotentes e usar `systemContext()` para acessar
 * dados de qualquer cliente.
 */

export interface ProcessorContext {
  job: Job;
  logger: Logger;
}

export type JobProcessor<N extends JobName> = (
  data: JobData<N>,
  context: ProcessorContext,
) => Promise<unknown>;

export type ProcessorRegistry = { [N in JobName]?: JobProcessor<N> };

/**
 * Rotina que só existe para a publicação automática (Fase 1, ARQUITETURA §34): com
 * `INSTAGRAM_ENABLED` desligada, o job que sai da fila não roda — nem fala com o Instagram, nem
 * enfileira nada. O agendamento dela não é registrado e o `syncSchedulers` a tira do Redis, mas
 * o worker já processa antes disso na subida: a rotina vencida durante o deploy (renovar-tokens
 * às 03:00, as métricas, o relatório do dia 1) ou um job de coleta enfileirado antes dele sairia
 * da fila uma última vez.
 */
function instagramOnly<N extends JobName>(name: N, processor: JobProcessor<N>): JobProcessor<N> {
  return async (data, context) => {
    if (!instagramEnabled()) {
      context.logger.info({ job: name }, INSTAGRAM_ROUTINE_DISABLED_LOG);
      return { disabled: true, summary: INSTAGRAM_ROUTINE_DISABLED_LOG };
    }
    return processor(data, context);
  };
}

/** Cada módulo registra aqui os seus processadores. */
export const processors: ProcessorRegistry = {
  [JobName.SendMail]: processSendMail,
  [JobName.SendPush]: processSendPush,
  // "Esqueci a senha" (SEC-04): o trabalho que dependia de o e-mail existir sai da requisição.
  [JobName.RequestPasswordReset]: (data, { logger }) => processPasswordResetRequest(data, logger),
  [JobName.GenerateMediaDerivatives]: (data, { logger }) =>
    generateMediaDerivatives(data.assetId, logger),
  [JobName.CleanupTempMedia]: (_data, { logger }) => cleanupTemporaryMedia(new Date(), logger),
  // Galerias: prova e grade de uma foto (fila `galleries`, uma por vez; ESPEC-FASES-2-4, F.7).
  [JobName.GenerateGalleryProof]: (data, { logger }) =>
    generateGalleryProof(data.itemId, data.watermarkHash, logger),
  // Galerias: .zip das fotos liberadas (fila `deliveries`, um por vez; falha vai para "Jobs falhados").
  [JobName.BuildGalleryZip]: (data, { logger }) => buildGalleryZip(data.downloadId, logger),
  // Galerias: lembretes, prazo vencido, validade, vencidas, .zip e prévias presas (só contagens no
  // resultado; param com a lista do posts:before-restore pendente; ESPEC-FASES-2-4, A.11).
  [JobName.GalleryRoutines]: (_data, { logger }) => runGalleryRoutines({ logger }),
  [JobName.GalleryCleanup]: (_data, { logger }) => runGalleryCleanup({ logger }),
  [JobName.RemindPendingApprovals]: (data, { logger }) =>
    remindPendingApprovals({ hours: data.hours, logger }),
  [JobName.PurgeExpiredSessions]: (_data, { logger }) => runSessionCleanup(logger),
  // Instagram (Fase C, passo C1; ARQUITETURA, seção 24).
  [JobName.RefreshSocialTokens]: instagramOnly(
    JobName.RefreshSocialTokens,
    async (_data, { logger }) => {
      // As linhas "{@conta} ({cliente}): …" e o resumo vão também para o resultado do job
      // (adaptação 4: sem console, INSTAGRAM-159); nenhum segredo nelas. Sem as linhas se um
      // cliente foi excluído de vez no meio (LGPD; `ROUTINES_WITH_CLIENT_TEXT`, ARQUITETURA §30).
      const startedAt = new Date();
      const result = await refreshInstagramTokens({ now: startedAt, logger });
      return withoutLinesIfClientErased(startedAt, {
        refreshed: result.refreshed,
        expired: result.expired,
        deferred: result.deferred,
        superseded: result.superseded,
        lines: result.lines,
        summary: result.summary,
      });
    },
  ),
  [JobName.ProcessInstagramWebhook]: (data, { logger }) =>
    processInstagramWebhook(data.payload, logger),
  // Motor de publicação (Fase C, passo C2; ARQUITETURA, seção 25). Payload {postId, version}.
  [JobName.DispatchDuePosts]: async (_data, { logger }) => {
    const result = await dispatchDuePosts({ now: new Date(), logger });
    return { ran: result.ran, dispatched: result.dispatched, skipped: result.skipped };
  },
  [JobName.CheckContainers]: async (_data, { logger }) => {
    const result = await checkContainers({ now: new Date(), logger });
    return { ran: result.ran, requeued: result.requeued, resumed: result.resumed };
  },
  [JobName.CreateContainer]: async (data, { logger }) =>
    (await runCreateContainer(data, defaultEngineDeps(logger))).outcome,
  [JobName.CheckContainerStatus]: async (data, { logger }) =>
    (await runCheckContainerStatus(data, defaultEngineDeps(logger))).outcome,
  [JobName.PublishContainer]: async (data, { logger }) =>
    (await runPublishContainer(data, defaultEngineDeps(logger))).outcome,
  // Nuvem (Fase C, passo C3; ARQUITETURA, seção 26).
  [JobName.RefreshCloudTokens]: async (_data, { logger }) => {
    const startedAt = new Date();
    const result = await refreshCloudTokens({ now: startedAt, logger });
    return withoutLinesIfClientErased(startedAt, {
      refreshed: result.refreshed,
      expired: result.expired,
      deferred: result.deferred,
      lines: result.lines,
      summary: result.summary,
    });
  },
  [JobName.ImportCloudFile]: (data, { logger }) => runCloudImport(data, { logger }),
  // Métricas (Fase D, passo D1; ARQUITETURA, seção 27). Payloads só com ids e o dia: nunca o
  // token. As linhas e o resumo dos "comandos" do Laravel vão para o resultado do job.
  [JobName.DispatchAccountMetrics]: instagramOnly(
    JobName.DispatchAccountMetrics,
    async (_data, { logger }) => {
      const startedAt = new Date();
      const result = await dispatchAccountMetrics({ now: startedAt, logger });
      return withoutLinesIfClientErased(startedAt, {
        queued: result.queued,
        lines: result.lines,
        summary: result.summary,
      });
    },
  ),
  [JobName.DispatchPostMetrics]: instagramOnly(
    JobName.DispatchPostMetrics,
    async (_data, { logger }) => {
      const result = await dispatchPostMetrics({ now: new Date(), logger });
      return { queued: result.queued, summary: result.summary };
    },
  ),
  [JobName.SyncAccountMetrics]: instagramOnly(
    JobName.SyncAccountMetrics,
    async (data, { logger }) => ({
      outcome: await syncAccountMetrics(data, { now: new Date(), logger }),
    }),
  ),
  [JobName.SyncPostMetrics]: instagramOnly(JobName.SyncPostMetrics, async (data, { logger }) => ({
    outcome: await syncPostMetrics(data, { now: new Date(), logger }),
  })),
  // Relatório mensal em PDF (Fase D, passo D2; ARQUITETURA, seção 28). Payloads só com ids e o mês.
  // A rotina do dia 1 é do Instagram (feita das métricas); o PDF pedido na tela continua.
  [JobName.SendMonthlyReports]: instagramOnly(
    JobName.SendMonthlyReports,
    async (_data, { logger }) => {
      const startedAt = new Date();
      const result = await dispatchMonthlyReports({ now: startedAt, logger });
      return withoutLinesIfClientErased(startedAt, {
        queued: result.queued,
        skipped: result.skipped,
        lines: result.lines,
        summary: result.summary,
      });
    },
  ),
  [JobName.GenerateMonthlyReport]: async (data, { logger }) => ({
    outcome: await runGenerateMonthlyReport(data, { logger }),
  }),
  // Saúde do sistema e retenção (Fase D, passo D3a; ARQUITETURA, seção 29).
  [JobName.CleanupLogs]: (_data, { logger }) => runLogRetention({ now: new Date(), logger }),
  [JobName.Heartbeat]: (_data, { logger }) => runHeartbeat({ logger }),
  // Comercial: PDF da versão enviada e do comprovante do aceite (fila `reports`, um Chromium por
  // vez; ESPEC-FASES-2-4, G.7; passo C5). Falha do Chromium marca `failed` e vai para "Jobs falhados".
  [JobName.RenderCommercialPdf]: (data, { logger }) => renderCommercialPdf(data, logger),
  // Financeiro: fees do mês, avisos do fee, conferência e batimento (ESPEC-FASES-2-4, H.8; passo
  // F4-5). Só contagens no resultado (`withoutClientText`); para com a lista do before-restore.
  [JobName.RunFinanceDaily]: (_data, { logger }) => runFinanceDaily({ logger }),
  // Comercial: vencimento dos orçamentos e lembretes com link novo (ESPEC-FASES-2-4, G.7; passo
  // C8). Só contagens no resultado (`withoutClientText`); param com a lista do before-restore.
  [JobName.ExpireQuotes]: (_data, { logger }) => runExpireQuotes({ logger }),
  [JobName.RemindCommercial]: (_data, { logger }) => runCommercialReminders({ logger }),
  // Cobrança: régua de lembretes (ESPEC-FASES-2-4, H.8; passo F4-6). Só contagens no resultado
  // (`withoutClientText`); para com a lista do before-restore.
  [JobName.DispatchFinanceReminders]: (_data, { logger }) => dispatchFinanceReminders({ logger }),
};

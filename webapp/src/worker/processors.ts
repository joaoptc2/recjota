import 'server-only';
import type { Job } from 'bullmq';
import { runSessionCleanup } from '@/server/auth/session-cleanup';
import { type JobData, JobName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';
import { processSendMail } from '@/server/mail/processor';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { runCloudImport } from '@/server/modules/cloud/import';
import { refreshCloudTokens } from '@/server/modules/cloud/token-refresh';
import { refreshInstagramTokens } from '@/server/modules/instagram/token-refresh';
import { processInstagramWebhook } from '@/server/modules/instagram/webhook';
import { cleanupTemporaryMedia, generateMediaDerivatives } from '@/server/modules/media/jobs';
import {
  checkContainers,
  dispatchDuePosts,
  prunePublishLogs,
} from '@/server/modules/publishing/dispatcher';
import {
  defaultEngineDeps,
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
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

/** Cada módulo registra aqui os seus processadores. */
export const processors: ProcessorRegistry = {
  [JobName.SendMail]: processSendMail,
  [JobName.SendPush]: processSendPush,
  [JobName.GenerateMediaDerivatives]: (data, { logger }) =>
    generateMediaDerivatives(data.assetId, logger),
  [JobName.CleanupTempMedia]: (_data, { logger }) => cleanupTemporaryMedia(new Date(), logger),
  [JobName.RemindPendingApprovals]: (data, { logger }) =>
    remindPendingApprovals({ hours: data.hours, logger }),
  [JobName.PurgeExpiredSessions]: (_data, { logger }) => runSessionCleanup(logger),
  // Instagram (Fase C, passo C1; ARQUITETURA, seção 24).
  [JobName.RefreshSocialTokens]: async (_data, { logger }) => {
    // As linhas "{@conta} ({cliente}): …" e o resumo vão também para o resultado do job
    // (adaptação 4: sem console, INSTAGRAM-159); nenhum segredo nelas.
    const result = await refreshInstagramTokens({ now: new Date(), logger });
    return {
      refreshed: result.refreshed,
      expired: result.expired,
      deferred: result.deferred,
      superseded: result.superseded,
      lines: result.lines,
      summary: result.summary,
    };
  },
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
    const result = await refreshCloudTokens({ now: new Date(), logger });
    return {
      refreshed: result.refreshed,
      expired: result.expired,
      deferred: result.deferred,
      lines: result.lines,
      summary: result.summary,
    };
  },
  [JobName.ImportCloudFile]: (data, { logger }) => runCloudImport(data, { logger }),
  [JobName.CleanupLogs]: async (_data, { logger }) => ({
    publishLogs: await prunePublishLogs({ now: new Date(), logger }),
  }),
};

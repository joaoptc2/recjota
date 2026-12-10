import 'server-only';
import type { Job } from 'bullmq';
import { runSessionCleanup } from '@/server/auth/session-cleanup';
import { type JobData, JobName } from '@/server/jobs/queues';
import type { Logger } from '@/server/lib/logger';
import { processSendMail } from '@/server/mail/processor';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { refreshInstagramTokens } from '@/server/modules/instagram/token-refresh';
import { processInstagramWebhook } from '@/server/modules/instagram/webhook';
import { cleanupTemporaryMedia, generateMediaDerivatives } from '@/server/modules/media/jobs';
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
    const result = await refreshInstagramTokens({ now: new Date(), logger });
    return {
      refreshed: result.refreshed,
      expired: result.expired,
      deferred: result.deferred,
      superseded: result.superseded,
    };
  },
  [JobName.ProcessInstagramWebhook]: (data, { logger }) =>
    processInstagramWebhook(data.payload, logger),
};

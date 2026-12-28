import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure } from '@/server/lib/action-result';
import { retryCommercialPdfs } from '@/server/modules/commercial/actions/retry-commercial-pdfs';
import { retryFailedJob } from './actions/retry-failed-job';

/**
 * Funções prontas para as Server Actions da saúde do sistema (Configurações): chamam o caso de
 * uso e devolvem o resultado para o alerta do topo (ARQUITETURA §29).
 */

/** "Tentar de novo" num job falhado (a referência `{fila}:{id}` vem da lista). */
export async function retryFailedJobAction(ref: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await retryFailedJob(ctx, { ref });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Gerar PDF de novo" da linha "Documentos comerciais" (Fase 3, passo C8). */
export async function retryCommercialPdfsAction(): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await retryCommercialPdfs(ctx);
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

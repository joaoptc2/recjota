import 'server-only';
import { z } from 'zod';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { ValidationError } from '@/server/lib/errors';
import type { Logger } from '@/server/lib/logger';
import { findClientByUlidWithArchived } from '@/server/modules/clients/queries';
import { financeActor } from '@/server/modules/finance/events';
import { FinanceEventSource } from '@/shared/enums';
import { COMMERCIAL_LGPD_TEXT, SIGNED_CONTRACTS_FIELD } from '@/shared/rules/commercial/lgpd';
import { CONFIRMATION_MAX, confirmationMatches, LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { cleanSingleLineText } from '@/shared/rules/text';
import { type EraseResult, eraseClient } from '../erase';
import { countSignedContracts } from '../records';

/**
 * "Excluir definitivamente" (`ClientDataController::destroy` do Laravel; ARQUITETURA §30):
 *
 * 1. cliente pelo ULID sem escopo, **também o arquivado** (decisão: arquivado no meio do caminho,
 *    por outra aba ou outra pessoa, é apagado de vez como o ativo — a pessoa confirmou o nome, e a
 *    tela não chega a um arquivado por outro caminho; no Laravel o route binding dava 404).
 *    Inexistente (ou malformado) → 404;
 * 2. **primeiro** a policy (`delete`: só o owner; admin e gestor → 403 mesmo com o nome certo,
 *    CLIENTES-127);
 * 3. depois a confirmação: limpa de controles (o NUL não dá 500) e aparada, com no máximo o
 *    tamanho do nome (255); vazia → "Digite o nome do cliente…" (no Laravel, a chave crua
 *    `validation.required`, CLIENTES-094); diferente do nome exato → a mensagem do Laravel
 *    (CLIENTES-093) e nada é apagado;
 * 4. com contrato assinado (Fase 3, C-D6; passo C9), a caixa "Já baixei os PDFs assinados" tem
 *    de vir marcada — sem ela, 422 no campo e nada é apagado (a tela mostra o aviso e a caixa);
 * 5. `eraseClient`: transação, depois os arquivos.
 */

const confirmationSchema = z
  .string()
  .overwrite(cleanSingleLineText)
  .trim()
  .min(1, { error: LGPD_MESSAGES.confirmRequired, abort: true })
  .max(CONFIRMATION_MAX, LGPD_MESSAGES.confirmMismatch);

export interface DeleteClientDataInput {
  confirmacao?: string | null;
  /** A caixa "Já baixei os PDFs assinados" (obrigatória com contrato assinado). */
  contratosBaixados?: boolean;
}

export async function deleteClientData(
  ctx: RequestContext,
  clientUlid: string,
  input: DeleteClientDataInput,
  options: {
    logger?: Logger;
    /** De onde veio a exclusão, para o histórico do financeiro (o painel, ou a CLI). */
    source?: typeof FinanceEventSource.Painel | typeof FinanceEventSource.Cli;
  } = {},
): Promise<EraseResult> {
  const client = await findClientByUlidWithArchived(clientUlid);
  assertCan(ctx, clientPolicy, 'delete', client);
  const parsed = confirmationSchema.safeParse(input.confirmacao ?? '');
  if (!parsed.success) {
    throw ValidationError.field(
      'confirmacao',
      parsed.error.issues[0]?.message ?? LGPD_MESSAGES.confirmRequired,
    );
  }
  if (!confirmationMatches(parsed.data, client.name)) {
    throw ValidationError.field('confirmacao', LGPD_MESSAGES.confirmMismatch);
  }
  if (input.contratosBaixados !== true && (await countSignedContracts(client.id)) > 0) {
    throw ValidationError.field(SIGNED_CONTRACTS_FIELD, COMMERCIAL_LGPD_TEXT.checkboxRequired);
  }
  return eraseClient(client.id, {
    causerId: ctx.user?.id ?? null,
    logger: options.logger,
    financeActor: financeActor(ctx, options.source ?? FinanceEventSource.Painel),
  });
}

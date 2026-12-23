import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import type { Transaction } from '@/server/db/client';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { type FinanceActor, financeActor } from '@/server/modules/finance/events';
import { materializeReleasedQuote, QUOTE_RELEASE_ACTOR } from '@/server/modules/finance/from-quote';
import { FinanceEventSource } from '@/shared/enums';

/**
 * Gancho da liberação da cobrança (ESPEC-FASES-2-4, B16 e G.5.6; passo F4-8).
 *
 * A Fase 3 grava `quotes.billing_released_at` na mesma transação do fato que libera a cobrança: o
 * aceite de um orçamento que **não** exige contrato (`applyAcceptance`, motivo
 * `accepted_without_contract`) e a última assinatura do contrato (`contract_signed`). Logo depois
 * de gravar a marca — ainda dentro da transação e **depois das travas** do orçamento e da versão
 * (ordem global: `quotes → quote_versions → …`) — o caso de uso chama esta função. A conversão do
 * contato em cliente (`convertLeadToClient`) também chama, para cada orçamento do contato que já
 * estava liberado sem cliente.
 *
 * Aqui entra a Fase 4: `materializeReleasedQuote(tx, quoteId)` cria os títulos das parcelas e o
 * fee mensal (idempotente pelos únicos parciais de `quote_installment_id` e `quote_id`).
 *
 * O aceite (ou a assinatura) já foi decidido e não pode cair por causa do financeiro: a
 * materialização roda num ponto de salvamento (`SAVEPOINT`). Se falhar, o ponto volta (o número do
 * título também), o aceite segue, o erro vai para o log só com ids e a rotina `financeiro-diario`
 * materializa no dia seguinte (rede de segurança, `findUnmaterializedQuotes`).
 */
export async function onQuoteBillingReleased(
  tx: Transaction,
  quoteId: number,
  options: { actor?: FinanceActor; createdBy?: number | null; logger?: Logger } = {},
): Promise<void> {
  try {
    await tx.transaction((savepoint) =>
      materializeReleasedQuote(savepoint, quoteId, {
        actor: options.actor ?? QUOTE_RELEASE_ACTOR,
        createdBy: options.createdBy ?? null,
      }),
    );
  } catch (error) {
    (options.logger ?? rootLogger).error(
      { err: error, quote_id: quoteId },
      'A cobrança do orçamento liberado não foi criada agora; a rotina do financeiro tenta de novo amanhã',
    );
  }
}

/**
 * Quem liberou a cobrança, para o histórico do financeiro: a pessoa do painel ou do portal (o
 * contexto da agência ou do cliente) ou, sem contexto, o contratante pelo link.
 */
export function billingReleaseActor(causer: RequestContext | null | undefined): {
  actor: FinanceActor;
  createdBy: number | null;
} {
  if (causer?.user == null) {
    return { actor: QUOTE_RELEASE_ACTOR, createdBy: null };
  }
  const source =
    causer.user.type === 'client' ? FinanceEventSource.Portal : FinanceEventSource.Painel;
  return {
    actor: financeActor(causer, source),
    createdBy: causer.user.type === 'agency' ? causer.user.id : null,
  };
}

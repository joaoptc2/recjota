import 'server-only';
import type { Transaction } from '@/server/db/client';

/**
 * Gancho da liberação da cobrança (ESPEC-FASES-2-4, B16 e G.5.6; passo F4-8).
 *
 * A Fase 3 grava `quotes.billing_released_at` na mesma transação do fato que libera a cobrança: o
 * aceite de um orçamento que **não** exige contrato (`applyAcceptance`, motivo
 * `accepted_without_contract`) e, no passo C7b, a última assinatura do contrato
 * (`contract_signed`). Logo depois de gravar a marca — ainda dentro da transação e **depois das
 * travas** do orçamento e da versão (ordem global: `quotes → quote_versions → …`) — o caso de uso
 * chama esta função.
 *
 * [F4-8] A Fase 4 troca o corpo por `materializeReleasedQuote(tx, quoteId)`, que insere em
 * `finance_recurrences`/`finance_entries` (idempotente pelos únicos parciais de `quote_id` e
 * `quote_installment_id`). Até lá, não faz nada: a rotina `financeiro-diario` da Fase 4 é a rede de
 * segurança e acha os orçamentos liberados por `billing_released_at`. Esta função não faz I/O fora
 * do banco e não pode lançar por regra de negócio (o aceite já foi decidido).
 */
export async function onQuoteBillingReleased(_tx: Transaction, _quoteId: number): Promise<void> {
  // [F4-8] gancho da materialização do financeiro: materializeReleasedQuote(_tx, _quoteId)
}

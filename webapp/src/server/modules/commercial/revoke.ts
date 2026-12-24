import 'server-only';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import {
  commercialLinks,
  contractSigners,
  contracts,
  contractVersions,
  quotes,
} from '@/server/db/schema';
import { CommercialLinkRevokedReason } from '@/shared/enums';

/**
 * Revoga os links comerciais (aceite de orçamento e assinatura de contrato) ainda não revogados
 * enviados a um e-mail (comparado sem diferenciar maiúsculas) nos clientes dados (`'all'`: em
 * todos, inclusive os orçamentos de contato sem cliente), na transação de quem tirou o acesso
 * (ESPEC A.4, passo C9): "Remover acesso", "Mudar papel" e a desativação, pelo agregador
 * `revokePublicLinksOfEmail`.
 *
 * Também o link vencido que ainda abre só para leitura (os 30 dias depois do prazo): quem perdeu o
 * acesso não lê mais o documento por ele. Motivo `access_removed`, sem evento na trilha do
 * documento: o evento pede a trava do documento (orçamento → … → link, ESPEC A.11), e esta
 * transação já segura as linhas do usuário — travar o orçamento aqui inverteria a ordem com um
 * aceite em andamento. Trava só os links (em ordem de id): o aceite que chegar depois espera esta
 * transação e encontra o link revogado; o que já travou o link termina antes. Devolve quantos.
 */
export async function revokeCommercialLinksOfEmail(
  db: DbOrTx,
  input: { email: string; clientIds: readonly number[] | 'all'; now: Date },
): Promise<number> {
  if (input.clientIds !== 'all' && input.clientIds.length === 0) {
    return 0;
  }
  const email = input.email.trim().toLowerCase();
  if (email === '') {
    return 0;
  }
  const ofClients =
    input.clientIds === 'all'
      ? undefined
      : or(
          inArray(
            commercialLinks.quoteId,
            db
              .select({ id: quotes.id })
              .from(quotes)
              .where(inArray(quotes.clientId, [...input.clientIds])),
          ),
          inArray(
            commercialLinks.contractSignerId,
            db
              .select({ id: contractSigners.id })
              .from(contractSigners)
              .innerJoin(
                contractVersions,
                eq(contractVersions.id, contractSigners.contractVersionId),
              )
              .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
              .where(inArray(contracts.clientId, [...input.clientIds])),
          ),
        );
  const targets = await db
    .select({ id: commercialLinks.id })
    .from(commercialLinks)
    .where(
      and(
        isNull(commercialLinks.revokedAt),
        sql`lower(${commercialLinks.recipientEmail}) = ${email}`,
        ofClients,
      ),
    )
    .orderBy(asc(commercialLinks.id))
    .for('update');
  if (targets.length === 0) {
    return 0;
  }
  const revoked = await db
    .update(commercialLinks)
    .set({
      revokedAt: input.now,
      revokedReason: CommercialLinkRevokedReason.AccessRemoved,
      updatedAt: input.now,
    })
    .where(
      and(
        inArray(
          commercialLinks.id,
          targets.map((target) => target.id),
        ),
        isNull(commercialLinks.revokedAt),
      ),
    )
    .returning({ id: commercialLinks.id });
  return revoked.length;
}

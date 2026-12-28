import 'server-only';
import { eq } from 'drizzle-orm';
import type { QuoteRecord } from '@/server/authz/policies/records';
import { type DbOrTx, getDb, type Transaction } from '@/server/db/client';
import {
  commercialLeads,
  commercialLinks,
  commercialOtpChallenges,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';

/**
 * Carregar por ULID **sem escopo de tenant** (a negativa vem da policy, 403) e travar na ordem global
 * do comercial (ESPEC-FASES-2-4, G.5): `quotes → quote_versions → contracts → contract_versions →
 * contract_signers → commercial_links → commercial_otp_challenges` (o contrato trava antes o
 * orçamento dele). ULID malformado ou inexistente → 404, sem consultar o banco no primeiro caso.
 *
 * As travas são `FOR NO KEY UPDATE`: serializam as escritas do documento sem bloquear o
 * `FOR KEY SHARE` das chaves estrangeiras de quem só referencia a linha (eventos, links, desafios).
 */

export type QuoteRow = typeof quotes.$inferSelect;
export type QuoteVersionRow = typeof quoteVersions.$inferSelect;
export type ContractRow = typeof contracts.$inferSelect;
export type ContractVersionRow = typeof contractVersions.$inferSelect;
export type ContractSignerRow = typeof contractSigners.$inferSelect;
export type CommercialLinkRow = typeof commercialLinks.$inferSelect;
export type CommercialOtpChallengeRow = typeof commercialOtpChallenges.$inferSelect;
export type QuoteAcceptanceRow = typeof quoteAcceptances.$inferSelect;

/** Textos do 404 do comercial (o caminho não existe ou o ULID está malformado). */
export const COMMERCIAL_NOT_FOUND = Object.freeze({
  quote:
    'Não encontramos este orçamento. Confira o endereço ou volte para a lista de orçamentos e tente de novo.',
  contract:
    'Não encontramos este contrato. Confira o endereço ou volte para a lista de contratos e tente de novo.',
  link: 'Não encontramos este link. Volte para a página do documento e tente de novo.',
  challenge: "Não encontramos este código. Toque em 'Enviar outro código' para receber um novo.",
  acceptance: 'Não encontramos este aceite. Volte para a página do orçamento e tente de novo.',
});

/** O orçamento com o responsável do contato (o que `quotePolicy` precisa). */
export type QuoteWithParty = QuoteRow & { leadOwnerUserId: number | null };

/** O registro que `quotePolicy` recebe. */
export function quoteRecordOf(quote: QuoteWithParty): QuoteRecord {
  return {
    clientId: quote.clientId,
    leadId: quote.leadId,
    ownerUserId: quote.ownerUserId,
    leadOwnerUserId: quote.leadOwnerUserId,
    status: quote.status,
    numberSeq: quote.numberSeq,
  };
}

async function leadOwnerOf(db: DbOrTx, leadId: number | null): Promise<number | null> {
  if (leadId === null) {
    return null;
  }
  const [lead] = await db
    .select({ ownerUserId: commercialLeads.ownerUserId })
    .from(commercialLeads)
    .where(eq(commercialLeads.id, leadId))
    .limit(1);
  return lead?.ownerUserId ?? null;
}

/** Orçamento por ULID (sem escopo), com o responsável do contato. */
export async function findQuoteByUlid(ulid: string, db: DbOrTx = getDb()): Promise<QuoteWithParty> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  const [quote] = await db.select().from(quotes).where(eq(quotes.ulid, ulid)).limit(1);
  if (quote === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return { ...quote, leadOwnerUserId: await leadOwnerOf(db, quote.leadId) };
}

/** Orçamento por id interno (sem escopo; para quem já chegou por outro registro, como o aceite). */
export async function findQuoteById(id: number, db: DbOrTx = getDb()): Promise<QuoteWithParty> {
  const [quote] = await db.select().from(quotes).where(eq(quotes.id, id)).limit(1);
  if (quote === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return { ...quote, leadOwnerUserId: await leadOwnerOf(db, quote.leadId) };
}

/** Trava o orçamento (primeiro da ordem global). */
export async function lockQuote(tx: Transaction, quoteId: number): Promise<QuoteWithParty> {
  const [quote] = await tx
    .select()
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .for('no key update')
    .limit(1);
  if (quote === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return { ...quote, leadOwnerUserId: await leadOwnerOf(tx, quote.leadId) };
}

/** Versão do orçamento por ULID (sem escopo). */
export async function findQuoteVersionByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<QuoteVersionRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  const [version] = await db
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.ulid, ulid))
    .limit(1);
  if (version === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return version;
}

/** Trava a versão do orçamento (depois do orçamento). */
export async function lockQuoteVersion(
  tx: Transaction,
  versionId: number,
): Promise<QuoteVersionRow> {
  const [version] = await tx
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.id, versionId))
    .for('no key update')
    .limit(1);
  if (version === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return version;
}

/** Contrato por ULID (sem escopo). */
export async function findContractByUlid(ulid: string, db: DbOrTx = getDb()): Promise<ContractRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  const [contract] = await db.select().from(contracts).where(eq(contracts.ulid, ulid)).limit(1);
  if (contract === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return contract;
}

/** Trava o contrato (quem chama já travou o orçamento dele). */
export async function lockContract(tx: Transaction, contractId: number): Promise<ContractRow> {
  const [contract] = await tx
    .select()
    .from(contracts)
    .where(eq(contracts.id, contractId))
    .for('no key update')
    .limit(1);
  if (contract === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return contract;
}

/** Trava a versão do contrato (depois do contrato). */
export async function lockContractVersion(
  tx: Transaction,
  versionId: number,
): Promise<ContractVersionRow> {
  const [version] = await tx
    .select()
    .from(contractVersions)
    .where(eq(contractVersions.id, versionId))
    .for('no key update')
    .limit(1);
  if (version === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return version;
}

/** Trava o signatário (depois da versão do contrato). */
export async function lockContractSigner(
  tx: Transaction,
  signerId: number,
): Promise<ContractSignerRow> {
  const [signer] = await tx
    .select()
    .from(contractSigners)
    .where(eq(contractSigners.id, signerId))
    .for('no key update')
    .limit(1);
  if (signer === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return signer;
}

/** Link por ULID (sem escopo): as ações da agência sobre um link ("Revogar", "Reenviar"). */
export async function findCommercialLinkByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<CommercialLinkRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.link);
  }
  const [link] = await db
    .select()
    .from(commercialLinks)
    .where(eq(commercialLinks.ulid, ulid))
    .limit(1);
  if (link === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.link);
  }
  return link;
}

/** Trava o link (depois do documento e do signatário). */
export async function lockCommercialLink(
  tx: Transaction,
  linkId: number,
): Promise<CommercialLinkRow> {
  const [link] = await tx
    .select()
    .from(commercialLinks)
    .where(eq(commercialLinks.id, linkId))
    .for('no key update')
    .limit(1);
  if (link === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.link);
  }
  return link;
}

/** Trava o desafio do código pelo ULID (o último da ordem global). */
export async function lockOtpChallengeByUlid(
  tx: Transaction,
  ulid: string,
): Promise<CommercialOtpChallengeRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.challenge);
  }
  const [challenge] = await tx
    .select()
    .from(commercialOtpChallenges)
    .where(eq(commercialOtpChallenges.ulid, ulid))
    .for('no key update')
    .limit(1);
  if (challenge === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.challenge);
  }
  return challenge;
}

/** Aceite por ULID (sem escopo): o anexo e o comprovante, conferidos pela policy do orçamento. */
export async function findQuoteAcceptanceByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<QuoteAcceptanceRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.acceptance);
  }
  const [acceptance] = await db
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.ulid, ulid))
    .limit(1);
  if (acceptance === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.acceptance);
  }
  return acceptance;
}

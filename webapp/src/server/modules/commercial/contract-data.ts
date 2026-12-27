import 'server-only';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type {
  ContractRecord,
  ContractSignerRecord,
  ContractVersionRecord,
} from '@/server/authz/policies/records';
import { type DbOrTx, getDb, type Transaction } from '@/server/db/client';
import {
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteVersions,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { RoleName, UserType } from '@/shared/enums';
import type { ContractClauseInstallment } from '@/shared/rules/commercial/contract-clauses';
import { CONTRACT_FLOW_MESSAGES } from '@/shared/rules/commercial/contract-flow';
import type { AcceptedItem } from '@/shared/rules/commercial/contract-terms';
import type { PushMessage } from '@/shared/rules/push';
import { limitText } from '@/shared/rules/text';
import {
  loadVersionChildren,
  type QuoteInstallmentRow,
  type QuoteItemRow,
  type QuoteParty,
} from './quote-data';
import type {
  ContractRow,
  ContractSignerRow,
  ContractVersionRow,
  QuoteAcceptanceRow,
  QuoteRow,
  QuoteVersionRow,
} from './records';
import { COMMERCIAL_NOT_FOUND } from './records';
import type { CommercialSettingsRow } from './settings';

/**
 * Leituras de apoio do contrato (ESPEC-FASES-2-4, G.3.2 itens 12 a 14, G.5.5; passos C7a e C7b):
 * carga por ULID **sem escopo** (a negativa vem da policy, 403), os registros que as policies
 * recebem, os signatários da versão na ordem de assinatura (travados na ordem global: `quotes →
 * quote_versions → contracts → contract_versions → contract_signers → commercial_links →
 * commercial_otp_challenges`), o orçamento aceito que alimenta os termos e as cláusulas, e quem
 * assina pela RecJota (o representante das Configurações → Comercial, ativo, proprietário ou
 * administrador). Nada aqui autoriza: quem chama já passou pela policy.
 */

/** O registro que `contractPolicy` recebe. */
export function contractRecordOf(
  contract: Pick<ContractRow, 'clientId' | 'status'>,
): ContractRecord {
  return { clientId: contract.clientId, status: contract.status };
}

export function contractVersionRecordOf(
  contract: Pick<ContractRow, 'clientId' | 'status'> | null,
  version: Pick<ContractVersionRow, 'status'>,
): ContractVersionRecord {
  return {
    contract: contract === null ? null : contractRecordOf(contract),
    status: version.status,
  };
}

export function contractSignerRecordOf(
  contract: Pick<ContractRow, 'clientId' | 'status'> | null,
  signer: Pick<ContractSignerRow, 'party' | 'email'>,
): ContractSignerRecord {
  return {
    contract: contract === null ? null : contractRecordOf(contract),
    party: signer.party,
    email: signer.email,
  };
}

/** Versão do contrato por ULID (sem escopo). */
export async function findContractVersionByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<ContractVersionRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  const [version] = await db
    .select()
    .from(contractVersions)
    .where(eq(contractVersions.ulid, ulid))
    .limit(1);
  if (version === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.contract);
  }
  return version;
}

/** Signatário por ULID (sem escopo), com a versão e o contrato dele. */
export async function findContractSignerByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<{ signer: ContractSignerRow; version: ContractVersionRow; contract: ContractRow }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.signerNotFound);
  }
  const [row] = await db
    .select({ signer: contractSigners, version: contractVersions, contract: contracts })
    .from(contractSigners)
    .innerJoin(contractVersions, eq(contractVersions.id, contractSigners.contractVersionId))
    .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
    .where(eq(contractSigners.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.signerNotFound);
  }
  return row;
}

/** Signatário por id (sem escopo, sem travar), com a versão e o contrato dele. */
export async function findContractSignerById(
  signerId: number,
  db: DbOrTx = getDb(),
): Promise<{ signer: ContractSignerRow; version: ContractVersionRow; contract: ContractRow }> {
  const [row] = await db
    .select({ signer: contractSigners, version: contractVersions, contract: contracts })
    .from(contractSigners)
    .innerJoin(contractVersions, eq(contractVersions.id, contractSigners.contractVersionId))
    .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
    .where(eq(contractSigners.id, signerId))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.signerNotFound);
  }
  return row;
}

/** A versão viva do contrato (`current_version`). */
export async function currentContractVersion(
  db: DbOrTx,
  contract: Pick<ContractRow, 'id' | 'currentVersion'>,
): Promise<ContractVersionRow | null> {
  const [version] = await db
    .select()
    .from(contractVersions)
    .where(
      and(
        eq(contractVersions.contractId, contract.id),
        eq(contractVersions.version, contract.currentVersion),
      ),
    )
    .limit(1);
  return version ?? null;
}

/** Os signatários da versão, na ordem de assinatura (sem travar). */
export async function versionSigners(db: DbOrTx, versionId: number): Promise<ContractSignerRow[]> {
  return db
    .select()
    .from(contractSigners)
    .where(eq(contractSigners.contractVersionId, versionId))
    .orderBy(asc(contractSigners.signOrder), asc(contractSigners.id));
}

/** Trava os signatários da versão, na ordem (depois da versão, na ordem global). */
export async function lockVersionSigners(
  tx: Transaction,
  versionId: number,
): Promise<ContractSignerRow[]> {
  return tx
    .select()
    .from(contractSigners)
    .where(eq(contractSigners.contractVersionId, versionId))
    .orderBy(asc(contractSigners.signOrder), asc(contractSigners.id))
    .for('no key update');
}

/** O contrato aberto (não cancelado) do orçamento, se existir. */
export async function activeContractOfQuote(
  db: DbOrTx,
  quoteId: number,
): Promise<ContractRow | null> {
  const [contract] = await db
    .select()
    .from(contracts)
    .where(
      and(
        eq(contracts.quoteId, quoteId),
        inArray(contracts.status, ['draft', 'awaiting_signatures', 'signed']),
      ),
    )
    .limit(1);
  return contract ?? null;
}

export interface AcceptedQuote {
  acceptance: QuoteAcceptanceRow;
  version: QuoteVersionRow;
  items: QuoteItemRow[];
  installments: QuoteInstallmentRow[];
}

/** O aceite e a versão aceita do orçamento, com itens e parcelas (imutáveis desde o envio). */
export async function loadAcceptedQuote(
  db: DbOrTx,
  quote: Pick<QuoteRow, 'id' | 'acceptedVersion'>,
): Promise<AcceptedQuote> {
  const [acceptance] = await db
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.quoteId, quote.id))
    .limit(1);
  if (acceptance === undefined) {
    throw new ConflictError(CONTRACT_FLOW_MESSAGES.quoteNotAccepted);
  }
  const [version] = await db
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.id, acceptance.quoteVersionId))
    .limit(1);
  if (version === undefined) {
    throw new ConflictError(CONTRACT_FLOW_MESSAGES.quoteNotAccepted);
  }
  const children = await loadVersionChildren(db, version.id);
  return { acceptance, version, ...children };
}

/** Os itens do orçamento aceito como os termos e as cláusulas leem. */
export function acceptedItemsOf(items: readonly QuoteItemRow[]): AcceptedItem[] {
  return items.map((item) => ({
    name: item.name,
    description: item.description,
    unit: item.unit,
    quantityMilli: item.quantityMilli,
    unitPriceCents: item.unitPriceCents,
    lineTotalCents: item.lineTotalCents,
    billing: item.billing,
    months: item.months,
    includedRevisionRounds: item.includedRevisionRounds,
    deliveryBusinessDays: item.deliveryBusinessDays,
    license: item.license ?? null,
    // G5-D6 (trilha G1): o item "Pacote de fotos" leva a cópia para `terms.photoPackage`.
    photosIncluded: item.photosIncluded,
    extraPhotoCents: item.extraPhotoCents,
  }));
}

/** As parcelas do orçamento aceito como a cláusula de preço as lê. */
export function clauseInstallmentsOf(
  installments: readonly QuoteInstallmentRow[],
): ContractClauseInstallment[] {
  return installments.map((installment) => ({
    label: installment.label,
    amountCents: installment.amountCents,
    dueKind: installment.dueKind,
    dueDays: installment.dueDays,
    dueDate: installment.dueDate,
    milestoneLabel: installment.milestoneLabel,
    methodHint: installment.methodHint,
  }));
}

export interface AgencySigner {
  userId: number;
  name: string;
  email: string;
}

const MANAGER_ROLES: readonly string[] = [RoleName.Owner, RoleName.Admin];

/**
 * Quem assina pela RecJota: o representante das Configurações → Comercial, se for uma pessoa
 * ativa da agência com papel de proprietário ou administrador (`contracts.sign_for_agency`).
 */
export async function loadAgencySigner(
  db: DbOrTx,
  settings: Pick<CommercialSettingsRow, 'signerUserId'>,
): Promise<AgencySigner | null> {
  if (settings.signerUserId === null) {
    return null;
  }
  const [person] = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role })
    .from(users)
    .where(
      and(
        eq(users.id, settings.signerUserId),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        eq(users.type, UserType.Agency),
      ),
    )
    .limit(1);
  if (person === undefined || person.role === null || !MANAGER_ROLES.includes(person.role)) {
    return null;
  }
  return { userId: person.id, name: person.name, email: person.email.trim().toLowerCase() };
}

/** Endereço absoluto do contrato no painel (e-mails da equipe). */
export function contractPanelUrl(contractUlid: string): string {
  return `${getEnv().APP_URL}${COMMERCIAL_ROUTES.contract(contractUlid)}`;
}

/** Endereço da verificação pública ("app.recjota.com.br/verificar"), como texto. */
export function verifyAddressText(): string {
  return `${new URL(getEnv().APP_URL).host}${COMMERCIAL_ROUTES.verify}`;
}

/** Endereço absoluto da verificação de um código. */
export function verifyCodeUrl(code: string): string {
  return `${getEnv().APP_URL}${COMMERCIAL_ROUTES.verifyCode(code)}`;
}

/** Os dados da notificação do contrato: sempre o ULID do cliente (exclusão LGPD). */
export function contractNotificationData(
  contract: Pick<ContractRow, 'ulid'>,
  quote: Pick<QuoteRow, 'ulid'>,
  party: QuoteParty,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    contract_ulid: contract.ulid,
    quote_ulid: quote.ulid,
    ...(party.client === null ? {} : { client_ulid: party.client.ulid }),
    ...extra,
  };
}

/** "Contrato 2026/045 assinado" (push da equipe, só com cliente). */
export function contractSignedPush(input: {
  number: string;
  clientName: string;
  contractUlid: string;
}): PushMessage {
  return {
    title: limitText(`Contrato assinado — ${input.clientName}`, 120),
    body: limitText(
      `Contrato ${input.number} assinado por todos. O PDF final, com a página de evidências, vai por e-mail.`,
      180,
    ),
    url: COMMERCIAL_ROUTES.contract(input.contractUlid),
    tag: `contrato-assinado-${input.contractUlid}`.slice(0, 64),
  };
}

/** "Falta a sua assinatura no contrato 2026/045 (Clínica Sol)" (push ao representante). */
export function agencyTurnPush(input: {
  number: string;
  clientName: string;
  contractUlid: string;
}): PushMessage {
  return {
    title: limitText(`Falta a sua assinatura — ${input.clientName}`, 120),
    body: limitText(
      `Falta a sua assinatura no contrato ${input.number} (${input.clientName}). Depois dela, o link vai sozinho para o contratante.`,
      180,
    ),
    url: COMMERCIAL_ROUTES.contract(input.contractUlid),
    tag: `contrato-assinar-${input.contractUlid}`.slice(0, 64),
  };
}

import 'server-only';
import { randomInt } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies/contract';
import { contractSignerPolicy } from '@/server/authz/policies/contract-signer';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan, seesEveryClient } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { contractSigners, contracts, contractVersions } from '@/server/db/schema';
import { JobName, jobIdFor } from '@/server/jobs/queues';
import { formatDate } from '@/server/lib/dates';
import {
  ConflictError,
  describeWait,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { VERIFICATION_CODE_ALPHABET } from '@/shared/commercial-view';
import {
  CommercialEventType,
  CommercialLinkRevokedReason,
  CommercialPdfStatus,
  ContractStatus,
  ContractVersionStatus,
  DocumentSequenceScope,
  QuoteStatus,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import {
  buildContractClauses,
  CONTRACT_TEMPLATE_VERSION,
} from '@/shared/rules/commercial/contract-clauses';
import {
  CONTRACT_FLOW_MESSAGES,
  contratanteSignerBlockers,
  signingDeadline,
} from '@/shared/rules/commercial/contract-flow';
import {
  type ContractTerms,
  type ContractTermsIssue,
  defaultContractTerms,
  validateContractTerms,
} from '@/shared/rules/commercial/contract-terms';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { contratadaBlocker } from '@/shared/rules/commercial/quote-blockers';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { maskEmail, sha256Hex } from '@/shared/rules/evidence';
import {
  cancelContractSchema,
  correctContractSchema,
  createContractSchema,
  remindSignerSchema,
  replaceSignerEmailSchema,
  saveContractDraftSchema,
  sendContractSchema,
} from '@/shared/schemas/commercial';
import {
  acceptedItemsOf,
  activeContractOfQuote,
  clauseInstallmentsOf,
  contractRecordOf,
  contractSignerRecordOf,
  currentContractVersion,
  findContractSignerByUlid,
  findContractVersionByUlid,
  loadAcceptedQuote,
  loadAgencySigner,
  lockVersionSigners,
} from '../contract-data';
import {
  issueSignerLink,
  notifyAgencyTurn,
  queueAgencyTurnNotices,
  queueSignatureRequestMail,
  signerWhatsAppUrl,
} from '../contract-notify';
import { buildContractDocument, type ContractDocumentSnapshot } from '../documents/contract-html';
import { appendCommercialEvent, contractDocumentKey, userActor } from '../events';
import { revokeCommercialLinks } from '../links';
import { flushQuoteOutbox } from '../notify';
import { allocateDocumentNumber, documentNumberOf } from '../numbering';
import { contratadaFromSettings, loadQuoteParty, type QuoteParty } from '../quote-data';
import {
  type ContractRow,
  type ContractSignerRow,
  type ContractVersionRow,
  findContractByUlid,
  findQuoteByUlid,
  lockContract,
  lockContractSigner,
  lockContractVersion,
  lockQuote,
  type QuoteWithParty,
  quoteRecordOf,
} from '../records';
import { type CommercialSettingsRow, readCommercialSettings } from '../settings';

/**
 * Contrato: rascunho, envio, correção, cancelamento e signatários (ESPEC-FASES-2-4, G.2.4 e G.5.5;
 * passo C7a). Todo caso de uso valida com Zod, autoriza pela policy (`contractPolicy`) e trava na
 * ordem global do módulo: `quotes → quote_versions → contracts → contract_versions →
 * contract_signers → commercial_links` (o contrato trava antes o orçamento dele). Trilha
 * encadeada na chave `contract:<ulid>`; auditoria do contrato (`Contract`). E-mails, push e o PDF
 * saem depois do commit.
 *
 * - **Gerar contrato** só do orçamento aceito, de cliente, que exige contrato ("Exige contrato",
 *   C-D10); um contrato aberto por orçamento (índice único parcial). Os termos nascem de
 *   `defaultContractTerms` (pessoa física = consumidor, multa ≤ 2%, juros pela taxa legal,
 *   arrependimento de 7 dias; portfólio desligado, C-D8/D9/D15).
 * - **Salvar** só o rascunho, com `lock_version`; desmarcar "consumidor" em PF só owner/admin, com
 *   justificativa (evento `consumer.unchecked`).
 * - **Enviar para assinatura**: termos, signatário e contratada (razão social e CNPJ válido das
 *   configurações, como no orçamento) conferidos antes de gravar (422 com a lista), cláusulas
 *   `contrato-v1` (minuta a revisar com advogado), HTML congelado com hash, código de verificação
 *   de 80 bits, prazo para assinar (Recife), representante da RecJota como primeiro signatário e,
 *   no 1º envio, o número por último.
 * - **Corrigir** anula as assinaturas (inclusive a da RecJota) e abre a versão seguinte; **cancelar**
 *   encerra antes da conclusão; contrato assinado não muda (o aditivo ainda não está no sistema).
 */

// ---------------------------------------------------------------------------
// Apoio

/** Código de verificação: 16 caracteres Crockford (80 bits), mostrado em grupos de 4. */
export function newVerificationCode(): string {
  let code = '';
  for (let index = 0; index < 16; index += 1) {
    code += VERIFICATION_CODE_ALPHABET[randomInt(0, VERIFICATION_CODE_ALPHABET.length)];
  }
  return code;
}

function contractLabel(contract: Pick<ContractRow, 'numberYear' | 'numberSeq'>): string {
  return documentNumberOf('contract', contract) ?? 'em rascunho';
}

function assertNotRestored(
  contract: Pick<ContractRow, 'restoreAttentionAt'>,
  quote: Pick<QuoteWithParty, 'restoreAttentionAt'>,
): void {
  const at = contract.restoreAttentionAt ?? quote.restoreAttentionAt;
  if (at !== null) {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.restoreBlocked(formatDate(at, AGENCY_TIMEZONE)));
  }
}

function assertClientActive(party: QuoteParty): void {
  if (party.client === null || party.client.archived) {
    throw new ConflictError(CONTRACT_FLOW_MESSAGES.clientArchived);
  }
}

function blockersError(blockers: readonly ContractTermsIssue[]): ValidationError {
  const fieldErrors: Record<string, string[]> = {};
  for (const blocker of blockers) {
    fieldErrors[blocker.field] ??= [];
    fieldErrors[blocker.field]?.push(blocker.message);
  }
  return new ValidationError(fieldErrors, CONTRACT_FLOW_MESSAGES.blocked, {
    details: { blockers },
  });
}

/**
 * A pendência da contratada para o contrato sair (razão social e CNPJ válido das Configurações →
 * Comercial; o CNPJ nasce em branco e o dono cadastra depois): a mesma regra e o mesmo texto do
 * envio do orçamento (`contratadaBlocker`). O rascunho nasce sem ela; o envio recusa.
 */
function contratadaIssues(
  settings: Pick<CommercialSettingsRow, 'contractorLegalName' | 'contractorDocument'>,
): ContractTermsIssue[] {
  const blocker = contratadaBlocker({
    legalName: settings.contractorLegalName,
    document: settings.contractorDocument,
  });
  return blocker === null ? [] : [blocker];
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** O contratante que assina, a partir do aceite (CPF só quando o aceite tem CPF). */
function contratanteSignerDefaults(input: {
  acceptance: {
    signerName: string;
    signerDocument: string | null;
    signerDocumentKind: string | null;
    signerRole: string | null;
    signerEmail: string | null;
  };
  contratante: { kind: string; document: string | null };
}) {
  const { acceptance, contratante } = input;
  const cpf =
    acceptance.signerDocumentKind === 'cpf' && acceptance.signerDocument !== null
      ? acceptance.signerDocument
      : contratante.kind === 'cpf'
        ? (contratante.document ?? '')
        : '';
  return {
    name: acceptance.signerName,
    document: cpf,
    documentKind: 'cpf' as const,
    roleTitle: acceptance.signerRole,
    email: (acceptance.signerEmail ?? '').trim().toLowerCase(),
  };
}

/** Grava o signatário da RecJota (representante das configurações), ordem 1. */
async function insertAgencySignerRow(
  tx: Transaction,
  versionId: number,
  input: {
    userId: number;
    name: string;
    email: string;
    contractorDocument: string;
    title: string | null;
  },
): Promise<ContractSignerRow> {
  const [row] = await tx
    .insert(contractSigners)
    .values({
      contractVersionId: versionId,
      party: SignerParty.Contratada,
      signOrder: SignerParty.signOrder(SignerParty.Contratada),
      name: input.name,
      document: input.contractorDocument,
      documentKind: 'cnpj',
      roleTitle: input.title,
      email: input.email,
      userId: input.userId,
      status: SignerStatus.Pending,
    })
    .returning();
  if (row === undefined) {
    throw new Error('O signatário da RecJota não foi gravado.');
  }
  return row;
}

async function loadForContractAction(
  ctx: RequestContext,
  contractUlid: string,
): Promise<ContractRow> {
  const found = await findContractByUlid(contractUlid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(found));
  return found;
}

// ---------------------------------------------------------------------------
// "Gerar contrato"

export interface CreatedContract {
  contractUlid: string;
  versionUlid: string;
  message: string;
}

export async function createContractFromQuote(
  ctx: RequestContext,
  input: unknown,
): Promise<CreatedContract> {
  const actor = requireContextUser(ctx);
  const data = parseInput(createContractSchema, input);
  const found = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(found));
  if (found.clientId === null) {
    throw new ConflictError(COMMERCIAL_MESSAGES.contract.needsClient);
  }
  assertCan(ctx, contractPolicy, 'create', { clientId: found.clientId });

  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    if (quote.clientId === null) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.needsClient);
    }
    if (quote.status !== QuoteStatus.Accepted) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.quoteNotAccepted);
    }
    if (quote.restoreAttentionAt !== null) {
      throw new ConflictError(
        QUOTE_FLOW_MESSAGES.restoreBlocked(formatDate(quote.restoreAttentionAt, AGENCY_TIMEZONE)),
      );
    }
    const party = await loadQuoteParty(tx, quote);
    assertClientActive(party);
    const existing = await activeContractOfQuote(tx, quote.id);
    if (existing !== null) {
      const number = documentNumberOf('contract', existing);
      throw new ConflictError(
        number === null
          ? CONTRACT_FLOW_MESSAGES.alreadyExistsDraft
          : COMMERCIAL_MESSAGES.contract.alreadyExists(number),
      );
    }
    const accepted = await loadAcceptedQuote(tx, quote);
    if (!accepted.version.contractRequired) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.contractNotRequired);
    }
    const settings = await readCommercialSettings(tx);
    const contratante = accepted.version.contratante;
    const terms = defaultContractTerms({
      contratanteKind: contratante.kind,
      items: acceptedItemsOf(accepted.items),
      installmentKinds: accepted.installments.map((installment) => installment.kind),
      settings: {
        lateFeeBpsPj: settings.lateFeeBpsPj,
        interestMonthlyBpsPj: settings.interestMonthlyBpsPj,
        correctionIndex: settings.correctionIndex,
        incidentNoticeBusinessDays: settings.incidentNoticeBusinessDays,
        suboperators: settings.suboperators,
        forumCityUf: settings.forumCityUf,
      },
    });

    let contract: ContractRow | undefined;
    try {
      [contract] = await tx
        .insert(contracts)
        .values({
          clientId: quote.clientId,
          quoteId: quote.id,
          quoteAcceptanceId: accepted.acceptance.id,
          title: accepted.version.title,
          status: ContractStatus.Draft,
          createdBy: actor.id,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError(CONTRACT_FLOW_MESSAGES.alreadyExistsDraft, { cause: error });
      }
      throw error;
    }
    if (contract === undefined) {
      throw new Error('O contrato não foi gravado.');
    }
    const [version] = await tx
      .insert(contractVersions)
      .values({
        contractId: contract.id,
        version: 1,
        status: ContractVersionStatus.Draft,
        terms,
        contratante,
        templateVersion: CONTRACT_TEMPLATE_VERSION,
        createdBy: actor.id,
      })
      .returning();
    if (version === undefined) {
      throw new Error('A versão do contrato não foi gravada.');
    }
    const agencySigner = await loadAgencySigner(tx, settings);
    if (agencySigner !== null) {
      await insertAgencySignerRow(tx, version.id, {
        userId: agencySigner.userId,
        name: agencySigner.name,
        email: agencySigner.email,
        contractorDocument: settings.contractorDocument,
        title: settings.signerTitle,
      });
    }
    await tx.insert(contractSigners).values({
      contractVersionId: version.id,
      party: SignerParty.Contratante,
      signOrder: SignerParty.signOrder(SignerParty.Contratante),
      status: SignerStatus.Pending,
      ...contratanteSignerDefaults({ acceptance: accepted.acceptance, contratante }),
    });
    const quoteNumber = documentNumberOf('quote', quote) ?? '';
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractCreated,
      actor: userActor(ctx),
      data: {
        contract: contract.ulid,
        version: 1,
        quote: quote.ulid,
        quoteVersion: accepted.version.version,
        acceptance: accepted.acceptance.ulid,
      },
      refs: { contractId: contract.id, quoteId: quote.id },
    });
    await auditWebappChange(tx, {
      model: 'Contract',
      event: 'created',
      subjectId: contract.id,
      clientId: contract.clientId,
      after: contract,
      causer: ctx,
    });
    return {
      contractUlid: contract.ulid,
      versionUlid: version.ulid,
      message: CONTRACT_FLOW_MESSAGES.created(quoteNumber),
    };
  });
}

// ---------------------------------------------------------------------------
// "Salvar rascunho"

export interface SavedContractDraft {
  versionUlid: string;
  lockVersion: number;
  /** Ajustes feitos sozinhos (pessoa física: multa e juros). */
  adjustments: string[];
  warnings: string[];
  /** O que ainda impede o envio (a tela leva cada um ao campo). */
  blockers: ContractTermsIssue[];
  message: string;
}

export async function saveContractDraft(
  ctx: RequestContext,
  input: unknown,
): Promise<SavedContractDraft> {
  const data = parseInput(saveContractDraftSchema, input);
  const found = await loadForContractAction(ctx, data.contractUlid);
  const foundVersion = await findContractVersionByUlid(data.versionUlid);
  if (foundVersion.contractId !== found.id) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  return withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    const version = await lockContractVersion(tx, foundVersion.id);
    if (contract.status === ContractStatus.Signed) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.signedImmutable);
    }
    if (
      contract.status !== ContractStatus.Draft ||
      version.status !== ContractVersionStatus.Draft
    ) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.notDraft);
    }
    assertCan(ctx, contractPolicy, 'update', contractRecordOf(contract));
    if (version.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.conflict);
    }
    const accepted = await loadAcceptedQuote(tx, quote);
    const settings = await readCommercialSettings(tx);
    const kind = version.contratante.kind;
    const terms = data.terms as ContractTerms;
    const previous = version.terms.consumer;
    const consumerChanged =
      kind === 'cpf' &&
      !terms.consumer.isConsumer &&
      (previous.isConsumer || previous.uncheckedReason !== terms.consumer.uncheckedReason);
    if (consumerChanged) {
      if (!seesEveryClient(ctx)) {
        throw new ForbiddenError(COMMERCIAL_MESSAGES.contract.consumerUncheckOnlyManagers);
      }
      if ((terms.consumer.uncheckedReason ?? '').trim() === '') {
        throw ValidationError.field(
          'terms.consumer.uncheckedReason',
          "Para desmarcar 'consumidor' num contratante pessoa física, escreva a justificativa (até 500 caracteres).",
        );
      }
    }
    const validation = validateContractTerms(terms, kind, {
      items: acceptedItemsOf(accepted.items),
    });
    const [saved] = await tx
      .update(contractVersions)
      .set({ terms: validation.terms, specialConditions: data.specialConditions })
      .where(eq(contractVersions.id, version.id))
      .returning();
    if (saved === undefined) {
      throw new Error('O rascunho do contrato não foi salvo.');
    }
    const signer = data.signers.contratante;
    await tx
      .update(contractSigners)
      .set({
        name: signer.name,
        document: signer.document,
        documentKind: 'cpf',
        roleTitle: signer.roleTitle,
        email: signer.email.trim().toLowerCase(),
      })
      .where(
        and(
          eq(contractSigners.contractVersionId, version.id),
          eq(contractSigners.party, SignerParty.Contratante),
        ),
      );
    if (consumerChanged && previous.isConsumer) {
      await appendCommercialEvent(tx, {
        documentKey: contractDocumentKey(contract.ulid),
        type: CommercialEventType.ConsumerUnchecked,
        actor: userActor(ctx),
        data: {
          version: version.version,
          reasonSha256: sha256Hex(terms.consumer.uncheckedReason ?? ''),
        },
        refs: { contractId: contract.id },
      });
    }
    await auditWebappChange(tx, {
      model: 'Contract',
      event: 'updated',
      subjectId: contract.id,
      clientId: contract.clientId,
      before: contract,
      after: contract,
      causer: ctx,
    });
    return {
      versionUlid: saved.ulid,
      lockVersion: saved.lockVersion,
      adjustments: validation.adjustments,
      warnings: validation.warnings,
      blockers: [
        ...validation.blockers,
        ...contratanteSignerBlockers({
          name: signer.name,
          document: signer.document,
          documentKind: 'cpf',
          email: signer.email,
        }),
        ...contratadaIssues(settings),
      ],
      message: CONTRACT_FLOW_MESSAGES.saved,
    };
  });
}

// ---------------------------------------------------------------------------
// "Enviar para assinatura"

export interface SentContract {
  contractUlid: string;
  versionUlid: string;
  number: string;
  version: number;
  /** Quem enviou é o representante: a tela abre "Assinar pela RecJota". */
  agencySignsNow: boolean;
  message: string;
}

export async function sendContractForSignature(
  ctx: RequestContext,
  input: unknown,
): Promise<SentContract> {
  const actor = requireContextUser(ctx);
  const data = parseInput(sendContractSchema, input);
  const found = await loadForContractAction(ctx, data.contractUlid);
  const foundVersion = await findContractVersionByUlid(data.versionUlid);
  if (foundVersion.contractId !== found.id) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }

  const sent = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    const version = await lockContractVersion(tx, foundVersion.id);
    if (contract.status === ContractStatus.Signed) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.signedImmutable);
    }
    if (
      contract.status !== ContractStatus.Draft ||
      version.status !== ContractVersionStatus.Draft
    ) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.notDraft);
    }
    assertCan(ctx, contractPolicy, 'send', contractRecordOf(contract));
    if (version.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.conflict);
    }
    assertNotRestored(contract, quote);
    if (quote.status !== QuoteStatus.Accepted) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.quoteNotAccepted);
    }
    const party = await loadQuoteParty(tx, quote);
    assertClientActive(party);
    const settings = await readCommercialSettings(tx);
    const agencySigner = await loadAgencySigner(tx, settings);
    if (agencySigner === null) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.noSigner);
    }
    const accepted = await loadAcceptedQuote(tx, quote);
    const signers = await lockVersionSigners(tx, version.id);
    const contratanteSigner = signers.find((signer) => signer.party === SignerParty.Contratante);
    const validation = validateContractTerms(version.terms, version.contratante.kind, {
      items: acceptedItemsOf(accepted.items),
    });
    // Tudo conferido antes da primeira gravação (signatário, número, versão, eventos e links):
    // com pendência — inclusive a contratada sem razão social ou sem CNPJ válido —, nada sai.
    const blockers = [
      ...validation.blockers,
      ...contratanteSignerBlockers(
        contratanteSigner === undefined
          ? null
          : {
              name: contratanteSigner.name,
              document: contratanteSigner.document,
              documentKind: contratanteSigner.documentKind,
              email: contratanteSigner.email,
            },
      ),
      ...contratadaIssues(settings),
    ];
    if (blockers.length > 0) {
      throw blockersError(blockers);
    }
    ContractStatus.assertCanTransitionTo(contract.status, ContractStatus.AwaitingSignatures);
    ContractVersionStatus.assertCanTransitionTo(version.status, ContractVersionStatus.Sent);
    const now = await dbClock(tx);
    const { issuedOn, deadlineAt } = signingDeadline(now, settings.signatureDeadlineDays);
    const contratada = await contratadaFromSettings(tx, settings);
    const quoteNumber = documentNumberOf('quote', quote) ?? '';

    // O representante da RecJota é o primeiro signatário, com os dados de agora.
    await tx
      .delete(contractSigners)
      .where(
        and(
          eq(contractSigners.contractVersionId, version.id),
          eq(contractSigners.party, SignerParty.Contratada),
        ),
      );
    await insertAgencySignerRow(tx, version.id, {
      userId: agencySigner.userId,
      name: agencySigner.name,
      email: agencySigner.email,
      contractorDocument: settings.contractorDocument,
      title: settings.signerTitle,
    });

    // Número: no 1º envio, depois de todas as conferências (a correção mantém o número).
    let numberYear = contract.numberYear;
    let numberSeq = contract.numberSeq;
    let number = documentNumberOf('contract', contract);
    if (number === null) {
      const allocated = await allocateDocumentNumber(tx, DocumentSequenceScope.Contract, {
        at: now,
      });
      numberYear = allocated.year;
      numberSeq = allocated.seq;
      number = allocated.number;
    }
    const clauses = buildContractClauses(validation.terms, {
      contratante: version.contratante,
      contratada,
      quoteNumber,
      quoteVersion: accepted.version.version,
      totalOnceCents: accepted.version.totalOnceCents,
      totalMonthlyCents: accepted.version.totalMonthlyCents,
      monthlyDueDay: accepted.version.monthlyDueDay,
      installments: clauseInstallmentsOf(accepted.installments),
      specialConditions: version.specialConditions,
    });
    const snapshot: ContractDocumentSnapshot = {
      templateVersion: CONTRACT_TEMPLATE_VERSION,
      number,
      version: version.version,
      issuedOn,
      quoteNumber,
      quoteVersion: accepted.version.version,
      title: contract.title,
      contratante: version.contratante,
      contratada,
      clauses,
    };
    const documentHtml = buildContractDocument(snapshot);
    const contentSha256 = sha256Hex(documentHtml);
    const [frozen] = await tx
      .update(contractVersions)
      .set({
        status: ContractVersionStatus.Sent,
        terms: validation.terms,
        contratada,
        clauses,
        templateVersion: CONTRACT_TEMPLATE_VERSION,
        snapshot: snapshot as unknown as Record<string, unknown>,
        documentHtml,
        contentSha256,
        verificationCode: newVerificationCode(),
        authorRightsAttestedBy: actor.id,
        authorRightsAttestedAt: now,
        frozenAt: now,
        sentAt: now,
        signingDeadlineAt: deadlineAt,
        pdfStatus: CommercialPdfStatus.Pending,
      })
      .where(eq(contractVersions.id, version.id))
      .returning();
    if (frozen === undefined) {
      throw new Error('A versão do contrato não foi congelada.');
    }
    const [after] = await tx
      .update(contracts)
      .set({
        status: ContractStatus.AwaitingSignatures,
        numberYear,
        numberSeq,
        currentVersion: version.version,
        reminderStage: 0,
      })
      .where(eq(contracts.id, contract.id))
      .returning();
    if (after === undefined) {
      throw new Error('O contrato não foi atualizado no envio.');
    }
    const documentKey = contractDocumentKey(contract.ulid);
    const actorEvent = userActor(ctx);
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.ContractVersionFrozen,
      actor: actorEvent,
      data: { version: version.version, versionUlid: version.ulid, contentSha256, number },
      refs: { contractId: contract.id },
    });
    await appendCommercialEvent(tx, {
      documentKey,
      type: CommercialEventType.ContractSent,
      actor: actorEvent,
      data: {
        version: version.version,
        number,
        signingDeadlineAt: deadlineAt.toISOString(),
        signers: [maskEmail(agencySigner.email), maskEmail(contratanteSigner?.email ?? '')],
        authorRightsAttested: true,
      },
      refs: { contractId: contract.id },
    });
    const agencySignsNow = agencySigner.userId === actor.id;
    if (!agencySignsNow) {
      await notifyAgencyTurn(tx, { agencySigner, contract, quote, party, number });
    }
    await auditWebappChange(tx, {
      model: 'Contract',
      event: 'updated',
      subjectId: contract.id,
      clientId: contract.clientId,
      before: contract,
      after,
      causer: ctx,
    });
    return { contract: after, version: frozen, number, party, agencySigner, agencySignsNow };
  });

  const outbox = new MailOutbox();
  outbox.job(
    JobName.RenderCommercialPdf,
    { kind: 'contract_version', id: sent.version.id },
    {
      jobId: jobIdFor(JobName.RenderCommercialPdf, 'contract_version', sent.version.id),
      priority: REPORT_JOB_PRIORITY.onDemand,
    },
  );
  if (!sent.agencySignsNow) {
    await queueAgencyTurnNotices(outbox, {
      agencySigner: sent.agencySigner,
      contract: sent.contract,
      party: sent.party,
      number: sent.number,
    });
  }
  await flushQuoteOutbox(outbox, sent.contract.ulid, 'envio do contrato');
  return {
    contractUlid: sent.contract.ulid,
    versionUlid: sent.version.ulid,
    number: sent.number,
    version: sent.version.version,
    agencySignsNow: sent.agencySignsNow,
    message: sent.agencySignsNow
      ? CONTRACT_FLOW_MESSAGES.sentAgencyNow(sent.number)
      : CONTRACT_FLOW_MESSAGES.sentAgencyNotified(sent.number, sent.agencySigner.name),
  };
}

// ---------------------------------------------------------------------------
// "Corrigir contrato" e "Cancelar contrato"

interface VoidedSigners {
  voided: ContractSignerRow[];
  linksRevoked: number;
}

/** Anula os signatários da versão (assinados também) e revoga os links deles. */
async function voidSigners(
  tx: Transaction,
  signers: readonly ContractSignerRow[],
  reason: CommercialLinkRevokedReason,
  now: Date,
): Promise<VoidedSigners> {
  const voided: ContractSignerRow[] = [];
  let linksRevoked = 0;
  for (const signer of signers) {
    linksRevoked += await revokeCommercialLinks(tx, { contractSignerId: signer.id }, reason, now);
    if (signer.status === SignerStatus.Voided) {
      continue;
    }
    await tx
      .update(contractSigners)
      .set({ status: SignerStatus.Voided, voidedAt: now })
      .where(eq(contractSigners.id, signer.id));
    voided.push(signer);
  }
  return { voided, linksRevoked };
}

async function lockCurrentVersion(
  tx: Transaction,
  contract: ContractRow,
): Promise<ContractVersionRow> {
  const current = await currentContractVersion(tx, contract);
  if (current === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  return lockContractVersion(tx, current.id);
}

function queueVoidedMails(
  outbox: MailOutbox,
  input: {
    party: QuoteParty;
    contract: Pick<ContractRow, 'ulid' | 'numberYear' | 'numberSeq'>;
    recipients: readonly Pick<ContractSignerRow, 'name' | 'email'>[];
    kind: 'canceled' | 'corrected';
    reason: string | null;
  },
): void {
  const number = documentNumberOf('contract', input.contract);
  const client = input.party.client;
  if (number === null || client === null) {
    return;
  }
  for (const recipient of input.recipients) {
    if (recipient.email.trim() === '') {
      continue;
    }
    outbox.add(
      'contract-voided',
      recipient.email,
      {
        clientName: client.name,
        contractUlid: input.contract.ulid,
        number,
        recipientName: recipient.name,
        kind: input.kind,
        reason: input.reason,
      },
      { clientUlid: client.ulid },
    );
  }
}

export interface CorrectedContract {
  versionUlid: string;
  version: number;
  message: string;
}

export async function correctContract(
  ctx: RequestContext,
  input: unknown,
): Promise<CorrectedContract> {
  const actor = requireContextUser(ctx);
  const data = parseInput(correctContractSchema, input);
  const found = await loadForContractAction(ctx, data.contractUlid);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    if (contract.status === ContractStatus.Signed) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.signedImmutable);
    }
    if (contract.status !== ContractStatus.AwaitingSignatures) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.notAwaiting);
    }
    assertCan(ctx, contractPolicy, 'correct', contractRecordOf(contract));
    if (contract.lockVersion !== data.lockVersion) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.conflict);
    }
    const version = await lockCurrentVersion(tx, contract);
    const signers = await lockVersionSigners(tx, version.id);
    const now = await dbClock(tx);
    ContractStatus.assertCanTransitionTo(contract.status, ContractStatus.Draft);
    ContractVersionStatus.assertCanTransitionTo(version.status, ContractVersionStatus.Superseded);
    const { voided, linksRevoked } = await voidSigners(
      tx,
      signers,
      CommercialLinkRevokedReason.Superseded,
      now,
    );
    await tx
      .update(contractVersions)
      .set({ status: ContractVersionStatus.Superseded, supersededAt: now, voidReason: data.reason })
      .where(eq(contractVersions.id, version.id));
    const [next] = await tx
      .insert(contractVersions)
      .values({
        contractId: contract.id,
        version: version.version + 1,
        status: ContractVersionStatus.Draft,
        terms: version.terms,
        contratante: version.contratante,
        specialConditions: version.specialConditions,
        templateVersion: CONTRACT_TEMPLATE_VERSION,
        createdBy: actor.id,
      })
      .returning();
    if (next === undefined) {
      throw new Error('A versão corrigida não foi gravada.');
    }
    for (const signer of signers) {
      await tx.insert(contractSigners).values({
        contractVersionId: next.id,
        party: signer.party,
        signOrder: signer.signOrder,
        name: signer.name,
        document: signer.document,
        documentKind: signer.documentKind,
        roleTitle: signer.roleTitle,
        email: signer.email,
        userId: signer.userId,
        status: SignerStatus.Pending,
      });
    }
    const [after] = await tx
      .update(contracts)
      .set({ status: ContractStatus.Draft, currentVersion: next.version, reminderStage: 0 })
      .where(eq(contracts.id, contract.id))
      .returning();
    if (after === undefined) {
      throw new Error('O contrato não foi atualizado na correção.');
    }
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractVersionVoided,
      actor: userActor(ctx),
      data: {
        version: version.version,
        by: next.version,
        linksRevoked,
        signaturesVoided: voided.filter((signer) => signer.status === SignerStatus.Signed).length,
      },
      refs: { contractId: contract.id },
    });
    await auditWebappChange(tx, {
      model: 'Contract',
      event: 'updated',
      subjectId: contract.id,
      clientId: contract.clientId,
      before: contract,
      after,
      causer: ctx,
    });
    const party = await loadQuoteParty(tx, quote);
    // Quem assinou (inclusive a RecJota) ou já recebeu o link fica sabendo que recomeça.
    queueVoidedMails(outbox, {
      party,
      contract,
      recipients: voided.filter(
        (signer) =>
          signer.status === SignerStatus.Signed || signer.party === SignerParty.Contratante,
      ),
      kind: 'corrected',
      reason: data.reason,
    });
    return {
      contractUlid: contract.ulid,
      versionUlid: next.ulid,
      version: next.version,
      message: CONTRACT_FLOW_MESSAGES.corrected(next.version),
    };
  });
  await flushQuoteOutbox(outbox, result.contractUlid, 'correção do contrato');
  return { versionUlid: result.versionUlid, version: result.version, message: result.message };
}

export interface CanceledContract {
  contractUlid: string;
  message: string;
}

export async function cancelContract(
  ctx: RequestContext,
  input: unknown,
): Promise<CanceledContract> {
  const data = parseInput(cancelContractSchema, input);
  const found = await loadForContractAction(ctx, data.contractUlid);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quoteId);
    const contract = await lockContract(tx, found.id);
    if (contract.status === ContractStatus.Signed) {
      throw new ConflictError(COMMERCIAL_MESSAGES.contract.signedImmutable);
    }
    if (contract.status === ContractStatus.Canceled) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.alreadyCanceled);
    }
    assertCan(ctx, contractPolicy, 'cancel', contractRecordOf(contract));
    const version = await lockCurrentVersion(tx, contract);
    const signers = await lockVersionSigners(tx, version.id);
    const now = await dbClock(tx);
    ContractStatus.assertCanTransitionTo(contract.status, ContractStatus.Canceled);
    const wasSent = version.status === ContractVersionStatus.Sent;
    const { voided, linksRevoked } = await voidSigners(
      tx,
      signers,
      CommercialLinkRevokedReason.Canceled,
      now,
    );
    if (version.status === ContractVersionStatus.Draft) {
      await tx
        .update(contractVersions)
        .set({ status: ContractVersionStatus.Discarded })
        .where(eq(contractVersions.id, version.id));
    }
    const [after] = await tx
      .update(contracts)
      .set({ status: ContractStatus.Canceled, canceledAt: now, cancelReason: data.reason })
      .where(eq(contracts.id, contract.id))
      .returning();
    if (after === undefined) {
      throw new Error('O contrato não foi cancelado.');
    }
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractCanceled,
      actor: userActor(ctx),
      data: { version: version.version, from: contract.status, linksRevoked },
      refs: { contractId: contract.id },
    });
    await auditWebappChange(tx, {
      model: 'Contract',
      event: 'updated',
      subjectId: contract.id,
      clientId: contract.clientId,
      before: contract,
      after,
      causer: ctx,
    });
    const party = await loadQuoteParty(tx, quote);
    if (wasSent) {
      queueVoidedMails(outbox, {
        party,
        contract,
        recipients: voided.filter(
          (signer) =>
            signer.status === SignerStatus.Signed || signer.party === SignerParty.Contratante,
        ),
        kind: 'canceled',
        reason: data.reason,
      });
    }
    return {
      contractUlid: contract.ulid,
      message: CONTRACT_FLOW_MESSAGES.canceled(contractLabel(contract)),
    };
  });
  await flushQuoteOutbox(outbox, result.contractUlid, 'cancelamento do contrato');
  return result;
}

// ---------------------------------------------------------------------------
// Signatários: "Trocar e-mail do signatário" e "Lembrar signatário"

export interface SignerLinkResult {
  message: string;
  /** Link novo do contratante (só existe aqui e no e-mail) e o WhatsApp pronto. */
  url: string | null;
  whatsAppUrl: string | null;
}

async function lockSignerChain(tx: Transaction, signerUlid: string) {
  const found = await findContractSignerByUlid(signerUlid, tx);
  const quote = await lockQuote(tx, found.contract.quoteId);
  const contract = await lockContract(tx, found.contract.id);
  const version = await lockContractVersion(tx, found.version.id);
  const signers = await lockVersionSigners(tx, version.id);
  const signer = await lockContractSigner(tx, found.signer.id);
  return { quote, contract, version, signers, signer };
}

export async function replaceSignerEmail(
  ctx: RequestContext,
  input: unknown,
): Promise<SignerLinkResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(replaceSignerEmailSchema, input);
  const found = await findContractSignerByUlid(data.signerUlid);
  assertCan(
    ctx,
    contractSignerPolicy,
    'view',
    contractSignerRecordOf(found.contract, found.signer),
  );
  const branding = await getAgencyBranding();
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const { quote, contract, version, signers, signer } = await lockSignerChain(
      tx,
      data.signerUlid,
    );
    assertCan(ctx, contractSignerPolicy, 'update', contractSignerRecordOf(contract, signer));
    if (signer.party === SignerParty.Contratada) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.emailReplaceAgency);
    }
    if (signer.status !== SignerStatus.Pending) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.emailReplaceSigned);
    }
    if (
      version.status !== ContractVersionStatus.Draft &&
      version.status !== ContractVersionStatus.Sent
    ) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.notAwaiting);
    }
    const email = data.email.trim().toLowerCase();
    if (email === signer.email.trim().toLowerCase()) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.emailUnchanged);
    }
    const now = await dbClock(tx);
    await tx.update(contractSigners).set({ email }).where(eq(contractSigners.id, signer.id));
    const updated = { ...signer, email };
    const masked = maskEmail(email);
    const number = documentNumberOf('contract', contract);
    let issued: Awaited<ReturnType<typeof issueSignerLink>> | null = null;
    const agencySigned = signers.some(
      (row) => row.party === SignerParty.Contratada && row.status === SignerStatus.Signed,
    );
    if (version.status === ContractVersionStatus.Sent && agencySigned && number !== null) {
      if (version.signingDeadlineAt === null || version.signingDeadlineAt <= now) {
        throw new ConflictError(CONTRACT_FLOW_MESSAGES.deadlinePassed);
      }
      issued = await issueSignerLink(tx, { signer: updated, version, createdBy: actor.id, now });
    } else {
      await revokeCommercialLinks(
        tx,
        { contractSignerId: signer.id },
        CommercialLinkRevokedReason.Reissued,
        now,
      );
    }
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractSignerEmailReplaced,
      actor: userActor(ctx),
      data: {
        signer: signer.ulid,
        from: maskEmail(signer.email),
        to: masked,
        ...(issued === null ? {} : { link: issued.link.ulid }),
      },
      refs: { contractId: contract.id },
    });
    const party = await loadQuoteParty(tx, quote);
    if (issued !== null && number !== null) {
      queueSignatureRequestMail(outbox, {
        kind: 'request',
        party,
        contract,
        number,
        version,
        signer: updated,
        agencySigner: signers.find((row) => row.party === SignerParty.Contratada) ?? null,
        url: issued.url,
      });
    }
    return {
      contractUlid: contract.ulid,
      message:
        issued === null
          ? CONTRACT_FLOW_MESSAGES.emailReplaced(masked)
          : CONTRACT_FLOW_MESSAGES.emailReplacedWithLink(masked),
      url: issued?.url ?? null,
      whatsAppUrl:
        issued === null || number === null
          ? null
          : signerWhatsAppUrl({
              agencyName: branding.name,
              number,
              signer: updated,
              phone: null,
              url: issued.url,
            }),
    };
  });
  await flushQuoteOutbox(outbox, result.contractUlid, 'troca do e-mail do signatário');
  return { message: result.message, url: result.url, whatsAppUrl: result.whatsAppUrl };
}

export async function remindSigner(ctx: RequestContext, input: unknown): Promise<SignerLinkResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(remindSignerSchema, input);
  const found = await findContractSignerByUlid(data.signerUlid);
  assertCan(
    ctx,
    contractSignerPolicy,
    'view',
    contractSignerRecordOf(found.contract, found.signer),
  );
  assertCan(
    ctx,
    contractSignerPolicy,
    'update',
    contractSignerRecordOf(found.contract, found.signer),
  );
  const limit = await consumeRateLimit(
    RATE_LIMITS.contractRemindSigner,
    `signer:${found.signer.ulid}`,
  );
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      `${COMMERCIAL_MESSAGES.contract.remindLimit} (espere ${describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds)))}).`,
    );
  }
  const branding = await getAgencyBranding();
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const { quote, contract, version, signers, signer } = await lockSignerChain(
      tx,
      data.signerUlid,
    );
    assertCan(ctx, contractSignerPolicy, 'update', contractSignerRecordOf(contract, signer));
    if (
      contract.status !== ContractStatus.AwaitingSignatures ||
      version.status !== ContractVersionStatus.Sent
    ) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.remindNotSent);
    }
    if (signer.status !== SignerStatus.Pending) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.remindNotPending);
    }
    const number = documentNumberOf('contract', contract) as string;
    const party = await loadQuoteParty(tx, quote);
    const now = await dbClock(tx);
    if (version.signingDeadlineAt === null || version.signingDeadlineAt <= now) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.deadlinePassed);
    }
    if (signer.party === SignerParty.Contratada) {
      const settings = await readCommercialSettings(tx);
      const agencySigner = await loadAgencySigner(tx, settings);
      if (agencySigner === null || agencySigner.userId !== signer.userId) {
        throw new ConflictError(COMMERCIAL_MESSAGES.contract.noSigner);
      }
      await notifyAgencyTurn(tx, { agencySigner, contract, quote, party, number });
      return {
        contractUlid: contract.ulid,
        agencySigner,
        party,
        number,
        contract,
        result: {
          message: CONTRACT_FLOW_MESSAGES.remindedAgency(signer.name),
          url: null,
          whatsAppUrl: null,
        } satisfies SignerLinkResult,
      };
    }
    const agencyPending = signers.some(
      (row) => row.signOrder < signer.signOrder && row.status !== SignerStatus.Signed,
    );
    if (agencyPending) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.remindNotYourTurn);
    }
    const issued = await issueSignerLink(tx, { signer, version, createdBy: actor.id, now });
    await appendCommercialEvent(tx, {
      documentKey: contractDocumentKey(contract.ulid),
      type: CommercialEventType.ContractSignerLinkIssued,
      actor: userActor(ctx),
      data: {
        signer: signer.ulid,
        link: issued.link.ulid,
        email: maskEmail(signer.email),
        reminder: true,
      },
      refs: { contractId: contract.id },
    });
    queueSignatureRequestMail(outbox, {
      kind: 'reminder',
      party,
      contract,
      number,
      version,
      signer,
      agencySigner: signers.find((row) => row.party === SignerParty.Contratada) ?? null,
      url: issued.url,
    });
    return {
      contractUlid: contract.ulid,
      agencySigner: null,
      party,
      number,
      contract,
      result: {
        message: CONTRACT_FLOW_MESSAGES.reminded(signer.name),
        url: issued.url,
        whatsAppUrl: signerWhatsAppUrl({
          agencyName: branding.name,
          number,
          signer,
          phone: null,
          url: issued.url,
        }),
      } satisfies SignerLinkResult,
    };
  });
  if (result.agencySigner !== null) {
    await queueAgencyTurnNotices(outbox, {
      agencySigner: result.agencySigner,
      contract: result.contract,
      party: result.party,
      number: result.number,
    });
  }
  await flushQuoteOutbox(outbox, result.contractUlid, 'lembrete do signatário');
  return result.result;
}

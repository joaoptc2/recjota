import 'server-only';
import { eq } from 'drizzle-orm';
import { auditWebappChange } from '@/server/audit/webapp';
import type { RequestContext } from '@/server/authz/context';
import type { Transaction } from '@/server/db/client';
import {
  contractSigners,
  contracts,
  contractVersions,
  NotificationType,
  quotes,
} from '@/server/db/schema';
import { JobName, jobIdFor } from '@/server/jobs/queues';
import { formatDate, formatTime } from '@/server/lib/dates';
import { ConflictError, type DomainError, GoneError, NotFoundError } from '@/server/lib/errors';
import { dbClock, type RequestEvidence } from '@/server/lib/evidence';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { Recipient } from '@/server/modules/notifications/recipients';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import {
  BillingReleasedReason,
  CommercialEventType,
  CommercialPdfStatus,
  ContractStatus,
  ContractVersionStatus,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import {
  allSigned,
  CONTRACT_FLOW_MESSAGES,
  earlierPendingCount,
  nextSignerOf,
} from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { maskEmail } from '@/shared/rules/evidence';
import { onQuoteBillingReleased } from './billing-release';
import {
  contractNotificationData,
  contractSignedPush,
  findContractSignerById,
  lockVersionSigners,
} from './contract-data';
import { issueSignerLink, queueSignatureRequestMail } from './contract-notify';
import { appendCommercialEvent, type CommercialEventActor, contractDocumentKey } from './events';
import { addTeamPush, flushQuoteOutbox, notifyQuoteTeam, quoteTeam } from './notify';
import { documentNumberOf } from './numbering';
import { consumeCommercialOtp } from './otp';
import { loadQuoteParty, type QuoteParty } from './quote-data';
import {
  type CommercialOtpChallengeRow,
  type ContractRow,
  type ContractSignerRow,
  type ContractVersionRow,
  lockContract,
  lockContractVersion,
  lockQuote,
  type QuoteWithParty,
} from './records';

/**
 * Núcleo da assinatura do contrato (ESPEC-FASES-2-4, G.2.4, G.2.6 e G.5.5; passo C7b), o mesmo para
 * a RecJota (código da agência), o link público e o portal. Ordem (C-D7): a RecJota assina
 * primeiro; o contratante fecha. Quem chama segura as travas na ordem global (`quotes → contracts →
 * contract_versions → contract_signers → commercial_links → commercial_otp_challenges`), já conferiu
 * o código por e-mail (`checkCommercialOtp` = `ok`) e o hash do documento mostrado. Aqui:
 *
 * 1. confere de novo a vez e a situação (corrigido, cancelado, vencido, já assinado: 409/410);
 * 2. consome o desafio, grava `otp.verified` e `contract.signer_signed` (o hash deste é a âncora do
 *    signatário, `event_hash`) e o signatário `signed` com IP, navegador, hora do banco, e-mail
 *    confirmado e os textos exatos das caixas;
 * 3. **última assinatura**: versão `signed` + `completed_at` + PDF final pendente, contrato `signed`,
 *    `quotes.billing_released_at` (`contract_signed`), o gancho do financeiro (F4-8),
 *    `contract.completed`, a notificação da equipe e a auditoria;
 * 4. senão: emite o link do próximo signatário (o contratante, depois da RecJota) e grava
 *    `contract.signer_link_issued`.
 *
 * E-mails, push e o job do PDF final saem depois do commit (`queueSignatureNotices`).
 */

/** Por onde a assinatura chegou (vai no evento e nas evidências). */
export type SignatureChannel = 'agency' | 'link' | 'portal';

export interface SignatureContext {
  quote: QuoteWithParty;
  contract: ContractRow;
  version: ContractVersionRow;
  /** Todos os signatários da versão, travados, na ordem de assinatura. */
  signers: ContractSignerRow[];
  signer: ContractSignerRow;
  party: QuoteParty;
  /** Relógio do banco, lido depois das travas. */
  now: Date;
}

/**
 * Trava quote → contrato → versão → signatários da versão (todos, na ordem) e relê o relógio do
 * banco. O signatário pedido sai da lista travada.
 */
export async function lockSignatureContext(
  tx: Transaction,
  signerId: number,
): Promise<SignatureContext> {
  const found = await findContractSignerById(signerId, tx);
  const quote = await lockQuote(tx, found.contract.quoteId);
  const contract = await lockContract(tx, found.contract.id);
  const version = await lockContractVersion(tx, found.version.id);
  const signers = await lockVersionSigners(tx, version.id);
  const signer = signers.find((row) => row.id === signerId);
  if (signer === undefined) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.signerNotFound);
  }
  const party = await loadQuoteParty(tx, quote);
  const now = await dbClock(tx);
  return { quote, contract, version, signers, signer, party, now };
}

/**
 * Por que esta assinatura não pode acontecer agora (ou `null`): cliente arquivado, contrato
 * cancelado, versão corrigida, assinatura já registrada, recusa, prazo vencido ou fora da vez
 * ("Ainda falta a assinatura da RecJota.").
 */
export function signatureBlocker(context: SignatureContext): DomainError | null {
  const { contract, version, signer, signers, party, now } = context;
  if (party.client === null || party.client.archived) {
    return new GoneError(CONTRACT_FLOW_MESSAGES.clientArchived);
  }
  if (contract.status === ContractStatus.Canceled) {
    return new GoneError(CONTRACT_FLOW_MESSAGES.publicCanceled);
  }
  if (signer.status === SignerStatus.Signed) {
    return new ConflictError(CONTRACT_FLOW_MESSAGES.alreadySigned);
  }
  if (
    version.status !== ContractVersionStatus.Sent ||
    signer.status === SignerStatus.Voided ||
    contract.status !== ContractStatus.AwaitingSignatures ||
    contract.currentVersion !== version.version
  ) {
    return new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  if (signer.status === SignerStatus.Declined) {
    return new ConflictError(CONTRACT_FLOW_MESSAGES.publicDeclined);
  }
  if (version.signingDeadlineAt === null || version.signingDeadlineAt.getTime() <= now.getTime()) {
    return new GoneError(CONTRACT_FLOW_MESSAGES.publicExpired);
  }
  if (earlierPendingCount(signers, signer.signOrder) > 0) {
    return new ConflictError(COMMERCIAL_MESSAGES.contract.agencyFirst);
  }
  return null;
}

export interface ApplySignatureInput {
  context: SignatureContext;
  /** O desafio do código, travado e já conferido (`ok`). */
  challenge: CommercialOtpChallengeRow;
  channel: SignatureChannel;
  evidence: RequestEvidence;
  actor: CommercialEventActor;
  /** Os textos exatos das caixas marcadas (gravados no signatário e nas evidências). */
  consentTexts: Record<string, string>;
  /** Quem agiu, para a auditoria (contexto da agência ou do portal; nulo no link). */
  causer: RequestContext | null;
}

export interface NextSignerLink {
  signer: ContractSignerRow;
  url: string;
}

export interface AppliedSignature {
  quote: QuoteWithParty;
  contract: ContractRow;
  version: ContractVersionRow;
  signer: ContractSignerRow;
  signers: ContractSignerRow[];
  party: QuoteParty;
  number: string;
  /** Foi a última assinatura (contrato concluído). */
  completed: boolean;
  /** O link do próximo signatário (o contratante, depois da RecJota). */
  next: NextSignerLink | null;
  /** A equipe avisada da conclusão. */
  team: Recipient[];
}

export async function applySignature(
  tx: Transaction,
  input: ApplySignatureInput,
): Promise<AppliedSignature> {
  const { context, challenge, evidence } = input;
  const blocker = signatureBlocker(context);
  if (blocker !== null) {
    throw blocker;
  }
  const { quote, contract, version, signer, party, now } = context;
  const number = documentNumberOf('contract', contract);
  if (number === null || version.contentSha256 === null) {
    throw new GoneError(COMMERCIAL_MESSAGES.publicContract.corrected);
  }
  SignerStatus.assertCanTransitionTo(signer.status, SignerStatus.Signed);
  const documentKey = contractDocumentKey(contract.ulid);
  const base = {
    documentKey,
    actor: input.actor,
    ip: evidence.ip,
    userAgent: evidence.userAgent,
    refs: { contractId: contract.id },
  };

  await consumeCommercialOtp(tx, challenge.id, now);
  await appendCommercialEvent(tx, {
    ...base,
    type: CommercialEventType.OtpVerified,
    data: { challenge: challenge.ulid, email: maskEmail(challenge.email), channel: input.channel },
  });
  const signedEvent = await appendCommercialEvent(tx, {
    ...base,
    type: CommercialEventType.ContractSignerSigned,
    data: {
      signer: signer.ulid,
      party: signer.party,
      version: version.version,
      versionUlid: version.ulid,
      contentSha256: version.contentSha256,
      channel: input.channel,
      email: maskEmail(signer.email),
      signedAt: now.toISOString(),
    },
  });
  const [signed] = await tx
    .update(contractSigners)
    .set({
      status: SignerStatus.Signed,
      signedAt: now,
      ip: evidence.ip,
      userAgent: evidence.userAgent,
      otpChallengeId: challenge.id,
      emailVerifiedAt: now,
      consentTexts: input.consentTexts,
      eventHash: signedEvent.hash,
    })
    .where(eq(contractSigners.id, signer.id))
    .returning();
  if (signed === undefined) {
    throw new Error('A assinatura não foi gravada.');
  }
  const signers = context.signers.map((row) => (row.id === signed.id ? signed : row));

  if (!allSigned(signers)) {
    const pending = nextSignerOf(signers);
    let next: NextSignerLink | null = null;
    if (pending !== null && pending.party === SignerParty.Contratante) {
      const issued = await issueSignerLink(tx, {
        signer: pending,
        version,
        createdBy: input.causer?.user?.id ?? null,
        now,
      });
      await appendCommercialEvent(tx, {
        ...base,
        type: CommercialEventType.ContractSignerLinkIssued,
        data: {
          signer: pending.ulid,
          link: issued.link.ulid,
          email: maskEmail(pending.email),
          afterSignatureOf: signer.party,
        },
      });
      next = { signer: pending, url: issued.url };
    }
    return {
      quote,
      contract,
      version,
      signer: signed,
      signers,
      party,
      number,
      completed: false,
      next,
      team: [],
    };
  }

  // Última assinatura: o contrato fecha e a cobrança é liberada na mesma transação.
  ContractVersionStatus.assertCanTransitionTo(version.status, ContractVersionStatus.Signed);
  ContractStatus.assertCanTransitionTo(contract.status, ContractStatus.Signed);
  const [completedVersion] = await tx
    .update(contractVersions)
    .set({
      status: ContractVersionStatus.Signed,
      completedAt: now,
      finalPdfStatus: CommercialPdfStatus.Pending,
      finalPdfError: null,
    })
    .where(eq(contractVersions.id, version.id))
    .returning();
  const [completedContract] = await tx
    .update(contracts)
    .set({
      status: ContractStatus.Signed,
      signedVersion: version.version,
      signedAt: now,
    })
    .where(eq(contracts.id, contract.id))
    .returning();
  if (completedVersion === undefined || completedContract === undefined) {
    throw new Error('A conclusão do contrato não foi gravada.');
  }
  const [releasedQuote] = await tx
    .update(quotes)
    .set({
      billingReleasedAt: quote.billingReleasedAt ?? now,
      billingReleasedReason: quote.billingReleasedReason ?? BillingReleasedReason.ContractSigned,
    })
    .where(eq(quotes.id, quote.id))
    .returning();
  if (quote.billingReleasedAt === null) {
    // [F4-8] gancho da materialização do financeiro: a última assinatura liberou a cobrança
    // (`billing_released_at`, motivo `contract_signed`), ainda nesta transação e depois das travas
    // do orçamento, do contrato, da versão e dos signatários. A Fase 4 troca o corpo de
    // `onQuoteBillingReleased` por `materializeReleasedQuote(tx, quoteId)`.
    await onQuoteBillingReleased(tx, quote.id);
  }
  await appendCommercialEvent(tx, {
    ...base,
    type: CommercialEventType.ContractCompleted,
    data: {
      version: version.version,
      versionUlid: version.ulid,
      contentSha256: version.contentSha256,
      completedAt: now.toISOString(),
      signers: signers.map((row) => ({ party: row.party, email: maskEmail(row.email) })),
      billingReleased: quote.billingReleasedAt === null,
    },
  });
  const team = await quoteTeam(tx, quote, party);
  await notifyQuoteTeam(
    tx,
    NotificationType.ContractSigned,
    team,
    contractNotificationData(contract, quote, party, { number }),
  );
  await auditWebappChange(tx, {
    model: 'Contract',
    event: 'updated',
    subjectId: contract.id,
    clientId: contract.clientId,
    before: contract,
    after: completedContract,
    causer: input.causer,
  });
  return {
    quote: { ...quote, ...(releasedQuote ?? {}) },
    contract: completedContract,
    version: completedVersion,
    signer: signed,
    signers,
    party,
    number,
    completed: true,
    next: null,
    team,
  };
}

/**
 * Depois do commit da assinatura: na conclusão, o job do PDF final (`contract_final`, fila
 * `reports` à frente do mensal; o e-mail `contract-signed` com o anexo sai quando o PDF fica pronto)
 * e o push da equipe; senão, o e-mail do link ao próximo signatário (sensível). Redis fora não
 * desfaz a assinatura.
 */
export async function queueSignatureNotices(applied: AppliedSignature): Promise<void> {
  const outbox = new MailOutbox();
  const client = applied.party.client;
  if (applied.completed) {
    outbox.job(
      JobName.RenderCommercialPdf,
      { kind: 'contract_final', id: applied.version.id },
      {
        jobId: jobIdFor(JobName.RenderCommercialPdf, 'contract_final', applied.version.id),
        priority: REPORT_JOB_PRIORITY.onDemand,
      },
    );
    if (client !== null) {
      await addTeamPush(
        outbox,
        applied.team,
        applied.party,
        contractSignedPush({
          number: applied.number,
          clientName: client.name,
          contractUlid: applied.contract.ulid,
        }),
      );
    }
  } else if (applied.next !== null) {
    queueSignatureRequestMail(outbox, {
      kind: 'request',
      party: applied.party,
      contract: applied.contract,
      number: applied.number,
      version: applied.version,
      signer: applied.next.signer,
      agencySigner:
        applied.signers.find((row) => row.party === SignerParty.Contratada) ?? applied.signer,
      url: applied.next.url,
    });
  }
  await flushQuoteOutbox(outbox, applied.contract.ulid, 'assinatura do contrato');
}

/** "16/01/2027" e "15:20" (Recife) de um instante. */
export function agencyDateAndTime(at: Date): { date: string; time: string } {
  return { date: formatDate(at, AGENCY_TIMEZONE), time: formatTime(at, AGENCY_TIMEZONE) };
}

/** O selo "Assinado pela RecJota em 16/01/2027 às 09:12 (Rafael J., Sócio-administrador)". */
export function agencySealOf(signers: readonly ContractSignerRow[]): string | null {
  const agency = signers.find(
    (row) => row.party === SignerParty.Contratada && row.status === SignerStatus.Signed,
  );
  if (agency === undefined || agency.signedAt === null) {
    return null;
  }
  const { date, time } = agencyDateAndTime(agency.signedAt);
  return COMMERCIAL_MESSAGES.publicContract.agencySeal(
    date,
    time,
    agency.name,
    agency.roleTitle ?? 'pela RecJota',
  );
}

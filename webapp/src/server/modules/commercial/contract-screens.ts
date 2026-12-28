import 'server-only';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies';
import { assertCan, can, seesEveryClient } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { commercialLinks, quoteVersions } from '@/server/db/schema';
import { dbClock } from '@/server/lib/evidence';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { assertCanOpenAgencyArea } from '@/server/modules/shell/navigation';
import {
  agencyDateBr,
  agencyDateTimeBr,
  COMMERCIAL_ROUTES,
  formatVerificationCode,
} from '@/shared/commercial-view';
import {
  CommercialEventType,
  type CommercialPdfStatus,
  type ContractStatus,
  ContractVersionStatus,
  SignerParty,
  SignerStatus,
} from '@/shared/enums';
import type { BrDocumentKind } from '@/shared/enums/br-document-kind';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { CONTRACT_SCREEN_MESSAGES } from '@/shared/rules/commercial/agency-screens';
import {
  type ContractSignerForm,
  type ContractTermsForm,
  contractSignerFormOf,
  contractTermsFormOf,
} from '@/shared/rules/commercial/contract-editor';
import { contractPartyBlockers } from '@/shared/rules/commercial/contract-flow';
import {
  type ContractTermsIssue,
  validateContractTerms,
} from '@/shared/rules/commercial/contract-terms';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  acceptedItemsOf,
  contractRecordOf,
  currentContractVersion,
  loadAgencySigner,
  versionSigners,
} from './contract-data';
import { contractDocumentKey, listCommercialEvents, verifyCommercialTrail } from './events';
import { documentNumberOf } from './numbering';
import { loadQuoteParty, loadVersionChildren } from './quote-data';
import { type QuotePlanLine, quotePlanOf } from './quote-plan';
import {
  type ContractRow,
  type ContractVersionRow,
  findContractByUlid,
  findQuoteById,
} from './records';
import { readCommercialSettings } from './settings';

/**
 * Leituras das telas da agência do contrato (ESPEC-FASES-2-4, G.2.4 e G.6; passo C10b): o editor
 * por campos (termos, avisos e bloqueios das regras legais, o plano do orçamento só para ler, quem
 * assina pelo contratante) e a página do contrato (situação, assinaturas na ordem — RecJota
 * primeiro —, PDFs enviado e assinado, código de verificação, links e trilha com "Trilha íntegra").
 * Carga por ULID sem escopo e a policy decide (403 de outro cliente). Nada de token em claro.
 */

const db = (): DbOrTx => getDb();

function contractLabel(contract: ContractRow): string {
  return documentNumberOf('contract', contract) ?? CONTRACT_SCREEN_MESSAGES.draftLabel;
}

async function quoteContext(contract: ContractRow) {
  const reader = db();
  const quote = await findQuoteById(contract.quoteId, reader);
  const [accepted] =
    quote.acceptedVersion === null
      ? []
      : await reader
          .select()
          .from(quoteVersions)
          .where(
            and(
              eq(quoteVersions.quoteId, quote.id),
              eq(quoteVersions.version, quote.acceptedVersion),
            ),
          )
          .limit(1);
  const party = await loadQuoteParty(reader, quote);
  return { quote, accepted: accepted ?? null, party };
}

// ---------------------------------------------------------------------------
// Editor

export type ContractEditorPage =
  | { kind: 'frozen'; contractUlid: string; label: string }
  | {
      kind: 'draft';
      contractUlid: string;
      versionUlid: string;
      lockVersion: number;
      version: number;
      label: string;
      title: string;
      clientName: string | null;
      quote: { ulid: string; number: string; version: number; href: string };
      contratanteKind: BrDocumentKind;
      terms: ContractTermsForm;
      specialConditions: string;
      signer: ContractSignerForm;
      plan: QuotePlanLine[];
      totals: { totalOnceCents: number; totalMonthlyCents: number };
      hasPricedLicenseItem: boolean;
      adjustments: string[];
      warnings: string[];
      blockers: ContractTermsIssue[];
      agencySigner: { name: string; title: string | null } | null;
      canUncheckConsumer: boolean;
      canSend: boolean;
      restoreBlocked: string | null;
    };

async function getContractEditorPage(
  ctx: RequestContext,
  ulid: string,
): Promise<ContractEditorPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  const contract = await findContractByUlid(ulid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(contract));
  const reader = db();
  const version = await currentContractVersion(reader, contract);
  const label = contractLabel(contract);
  if (version === null || version.status !== ContractVersionStatus.Draft) {
    return { kind: 'frozen', contractUlid: contract.ulid, label };
  }
  assertCan(ctx, contractPolicy, 'update', contractRecordOf(contract));
  const { quote, accepted, party } = await quoteContext(contract);
  const [signers, settings, children, plan] = await Promise.all([
    versionSigners(reader, version.id),
    readCommercialSettings(reader),
    accepted === null
      ? Promise.resolve({ items: [], installments: [] })
      : loadVersionChildren(reader, accepted.id),
    accepted === null ? Promise.resolve([]) : quotePlanOf(reader, accepted.id),
  ]);
  const agencySigner = await loadAgencySigner(reader, settings);
  const items = acceptedItemsOf(children.items);
  const validation = validateContractTerms(version.terms, version.contratante.kind, { items });
  const contratante = signers.find((row) => row.party === SignerParty.Contratante) ?? null;
  return {
    kind: 'draft',
    contractUlid: contract.ulid,
    versionUlid: version.ulid,
    lockVersion: version.lockVersion,
    version: version.version,
    label,
    title: contract.title,
    clientName: party.client?.name ?? null,
    quote: {
      ulid: quote.ulid,
      number: documentNumberOf('quote', quote) ?? '',
      version: quote.acceptedVersion ?? 1,
      href: COMMERCIAL_ROUTES.quote(quote.ulid),
    },
    contratanteKind: version.contratante.kind,
    terms: contractTermsFormOf(version.terms),
    specialConditions: version.specialConditions ?? '',
    signer: contractSignerFormOf(contratante),
    plan,
    totals: {
      totalOnceCents: accepted?.totalOnceCents ?? 0,
      totalMonthlyCents: accepted?.totalMonthlyCents ?? 0,
    },
    hasPricedLicenseItem: items.some(
      (item) => item.unit === 'licenca_uso' && item.unitPriceCents > 0,
    ),
    adjustments: validation.adjustments,
    warnings: validation.warnings,
    // A mesma lista do salvar e do envio: termos, signatário do contratante e contratada (CNPJ).
    blockers: [
      ...validation.blockers,
      ...contractPartyBlockers(
        contratante === null
          ? null
          : {
              name: contratante.name,
              document: contratante.document,
              documentKind: contratante.documentKind,
              email: contratante.email,
            },
        { legalName: settings.contractorLegalName, document: settings.contractorDocument },
      ),
    ],
    agencySigner:
      agencySigner === null ? null : { name: agencySigner.name, title: settings.signerTitle },
    canUncheckConsumer: seesEveryClient(ctx),
    canSend: can(ctx, contractPolicy, 'send', contractRecordOf(contract)),
    restoreBlocked:
      contract.restoreAttentionAt === null
        ? null
        : COMMERCIAL_MESSAGES.quote.restoreAttention(agencyDateBr(contract.restoreAttentionAt)),
  };
}

export const loadContractEditorPage = memoizePerRequest(getContractEditorPage);

// ---------------------------------------------------------------------------
// Página do contrato

export interface ContractDetailSigner {
  ulid: string;
  party: SignerParty;
  partyLabel: string;
  name: string;
  email: string;
  roleTitle: string | null;
  status: SignerStatus;
  statusLine: string;
  /** É a vez dele (o anterior já assinou). */
  turn: boolean;
}

export interface ContractTrailEvent {
  seq: number;
  label: string;
  actor: string;
  date: string;
  time: string;
  ip: string | null;
  hashShort: string;
}

export interface ContractDetailPage {
  contractUlid: string;
  title: string;
  status: ContractStatus;
  label: string;
  version: number;
  versionStatus: ContractVersionStatus;
  clientName: string | null;
  clientHref: string | null;
  quote: { ulid: string; number: string; version: number; href: string };
  totals: { totalOnceCents: number; totalMonthlyCents: number };
  signers: ContractDetailSigner[];
  /** "Contrato assinado por todos em … às …" quando concluído. */
  completedLine: string | null;
  deadlineLine: string | null;
  verificationCode: string | null;
  sentPdf: { status: CommercialPdfStatus | null; href: string | null };
  signedPdf: { status: CommercialPdfStatus | null; href: string | null };
  links: Array<{ recipient: string; state: 'active' | 'revoked' | 'expired'; opens: number }>;
  trail: { intact: boolean; events: ContractTrailEvent[] } | null;
  /** Quem está logado é o representante e é a vez da RecJota. */
  agencyTurnIsMine: boolean;
  /** É a vez da RecJota, mas o representante é outra pessoa (o aviso diz quem). */
  agencyWaitingFor: string | null;
  can: {
    edit: boolean;
    correct: boolean;
    cancel: boolean;
    manageSigners: boolean;
    regeneratePdf: boolean;
  };
  restoreBlocked: string | null;
  /** O `lock_version` do contrato (o "Corrigir contrato" confere). */
  contractLockVersion: number;
}

async function getContractDetailPage(
  ctx: RequestContext,
  ulid: string,
): Promise<ContractDetailPage> {
  assertCanOpenAgencyArea(ctx, 'commercial');
  const contract = await findContractByUlid(ulid);
  const record = contractRecordOf(contract);
  assertCan(ctx, contractPolicy, 'view', record);
  const reader = db();
  const version = await currentContractVersion(reader, contract);
  const { quote, accepted, party } = await quoteContext(contract);
  const signers = version === null ? [] : await versionSigners(reader, version.id);
  const now = await dbClock(reader);
  const linkRows =
    version === null
      ? []
      : await reader
          .select()
          .from(commercialLinks)
          .where(
            and(
              isNotNull(commercialLinks.contractSignerId),
              eq(commercialLinks.purpose, 'contract_signature'),
            ),
          )
          .orderBy(desc(commercialLinks.id));
  const signerIds = new Set(signers.map((signer) => signer.id));
  const links = linkRows
    .filter((link) => link.contractSignerId !== null && signerIds.has(link.contractSignerId))
    .map((link) => ({
      recipient: link.recipientName ?? link.recipientEmail ?? '',
      state:
        link.revokedAt !== null
          ? ('revoked' as const)
          : link.expiresAt.getTime() <= now.getTime()
            ? ('expired' as const)
            : ('active' as const),
      opens: link.openCount,
    }));
  const awaiting = contract.status === 'awaiting_signatures' && version?.status === 'sent';
  let previousSigned = true;
  const detailSigners: ContractDetailSigner[] = signers
    .filter((signer) => signer.status !== SignerStatus.Voided)
    .map((signer) => {
      const turn = awaiting && signer.status === SignerStatus.Pending && previousSigned;
      previousSigned = previousSigned && signer.status === SignerStatus.Signed;
      const when = signer.signedAt === null ? null : agencyDateTimeBr(signer.signedAt);
      return {
        ulid: signer.ulid,
        party: signer.party,
        partyLabel: CONTRACT_SCREEN_MESSAGES.signerParty[signer.party],
        name: signer.name,
        email: signer.email,
        roleTitle: signer.roleTitle,
        status: signer.status,
        statusLine: CONTRACT_SCREEN_MESSAGES.signerStatus(
          SignerStatus.label(signer.status),
          when === null ? null : `${when.date} às ${when.time}`,
        ),
        turn,
      };
    });
  const agency = detailSigners.find((signer) => signer.party === SignerParty.Contratada);
  const agencyRow = signers.find((signer) => signer.party === SignerParty.Contratada);
  const agencyTurn = agency?.turn === true;
  const mine =
    agencyTurn &&
    agencyRow !== undefined &&
    agencyRow.userId !== null &&
    agencyRow.userId === ctx.user?.id &&
    can(ctx, contractPolicy, 'signAsAgency', record);
  let trail: ContractDetailPage['trail'] = null;
  if (can(ctx, contractPolicy, 'viewTrail', record)) {
    const key = contractDocumentKey(contract.ulid);
    const [events, verification] = await Promise.all([
      listCommercialEvents(reader, key),
      verifyCommercialTrail(reader, key),
    ]);
    trail = {
      intact: verification.ok,
      events: events.map((event) => {
        const when = agencyDateTimeBr(event.occurredAt);
        return {
          seq: event.seq,
          label: CommercialEventType.label(event.type),
          actor: event.actorLabel,
          date: when.date,
          time: when.time,
          ip: event.ip,
          hashShort: event.hash.slice(0, 12),
        };
      }),
    };
  }
  const completedAt = version?.completedAt ?? null;
  const completed = completedAt === null ? null : agencyDateTimeBr(completedAt);
  const frozen = version !== null && version.frozenAt !== null;
  const versionRow: ContractVersionRow | null = version;
  return {
    contractUlid: contract.ulid,
    title: contract.title,
    status: contract.status,
    label: contractLabel(contract),
    version: version?.version ?? contract.currentVersion,
    versionStatus: version?.status ?? ContractVersionStatus.Draft,
    clientName: party.client?.name ?? null,
    clientHref: party.client === null ? null : CLIENT_ROUTES.show(party.client.ulid),
    quote: {
      ulid: quote.ulid,
      number: documentNumberOf('quote', quote) ?? '',
      version: quote.acceptedVersion ?? 1,
      href: COMMERCIAL_ROUTES.quote(quote.ulid),
    },
    totals: {
      totalOnceCents: accepted?.totalOnceCents ?? 0,
      totalMonthlyCents: accepted?.totalMonthlyCents ?? 0,
    },
    signers: detailSigners,
    completedLine:
      completed === null
        ? null
        : COMMERCIAL_MESSAGES.contract.completed(completed.date, completed.time),
    deadlineLine:
      awaiting && versionRow?.signingDeadlineAt
        ? CONTRACT_SCREEN_MESSAGES.deadline(agencyDateBr(versionRow.signingDeadlineAt))
        : null,
    verificationCode:
      frozen && versionRow?.verificationCode
        ? formatVerificationCode(versionRow.verificationCode)
        : null,
    sentPdf: {
      status: frozen ? (versionRow?.pdfStatus ?? null) : null,
      href:
        frozen && versionRow?.pdfStatus === 'ready'
          ? COMMERCIAL_ROUTES.contractPdf(contract.ulid, 'enviado')
          : null,
    },
    signedPdf: {
      status: completedAt === null ? null : (versionRow?.finalPdfStatus ?? null),
      href:
        completedAt !== null && versionRow?.finalPdfStatus === 'ready'
          ? COMMERCIAL_ROUTES.contractPdf(contract.ulid, 'assinado')
          : null,
    },
    links,
    trail,
    agencyTurnIsMine: mine,
    agencyWaitingFor: agencyTurn && !mine && agency !== undefined ? agency.name : null,
    can: {
      edit: version?.status === 'draft' && can(ctx, contractPolicy, 'update', record),
      correct: can(ctx, contractPolicy, 'correct', record),
      cancel: can(ctx, contractPolicy, 'cancel', record),
      manageSigners: awaiting && can(ctx, contractPolicy, 'manageSigners', record),
      regeneratePdf: frozen && can(ctx, contractPolicy, 'viewTrail', record),
    },
    contractLockVersion: contract.lockVersion,
    restoreBlocked:
      contract.restoreAttentionAt === null
        ? null
        : COMMERCIAL_MESSAGES.quote.restoreAttention(agencyDateBr(contract.restoreAttentionAt)),
  };
}

export const loadContractDetailPage = memoizePerRequest(getContractDetailPage);

/** Título da aba: "Contrato 2026/045" ou "Contrato (rascunho)". */
export function contractPageTitle(page: { label: string }): string {
  return page.label === CONTRACT_SCREEN_MESSAGES.draftLabel
    ? 'Contrato (rascunho)'
    : `Contrato ${page.label}`;
}

import 'server-only';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { getRequestContext, type RequestContext } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies';
import { can, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, contractSigners, contracts, contractVersions } from '@/server/db/schema';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { RateLimitedError, ServiceUnavailableError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { getShellBranding } from '@/server/modules/shell/queries';
import { agencyDateTimeBr, COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { ContractStatus, SignerParty, SignerStatus } from '@/shared/enums';
import {
  CONTRACT_PUBLIC_MESSAGES,
  CONTRACT_SIGN_FIELDS as F,
  PORTAL_CONTRACT_STATUS_LABELS,
  type PortalContractStatus,
} from '@/shared/rules/commercial/contract-screens';
import { waitLabel } from '@/shared/rules/commercial/quote-screens';
import { contractRecordOf } from './contract-data';
import { documentNumberOf } from './numbering';
import {
  type PortalContractDetail,
  portalContractDetail,
  requestPortalSignatureCode,
  signContractInPortal,
} from './portal-contract';
import {
  ContractIntegrityError,
  confirmSignature,
  declineSignature,
  type OpenContractLinkResult,
  openContractLink,
  type PublicContractView,
  requestSignatureCode,
  type SignatureCodeSent,
  type SignatureDone,
} from './public-contract';
import { type VerifiedDocument, verifyDocument } from './verification';

/**
 * Telas do contrato para o cliente (ESPEC-FASES-2-4, A.4, A.5, G.2.6 a G.2.8; passo C11b): o
 * link público `/contrato/<token>` (ler, assinar com código por `OtpInput`, recusar), a
 * verificação pública `/verificar/<código>` (sem enumeração: código malformado e inexistente dão a
 * mesma resposta) e os contratos no portal (`/portal/contratos/**`, só client_admin). Junta os
 * casos de uso do C7b com o que a tela precisa (nome da agência, estados próprios da página:
 * limite estourado, Redis fora, documento que não confere com o hash) e traz as funções prontas
 * das Server Actions (o token e o código nunca voltam no retorno). Nada técnico no portal.
 */

// ---------------------------------------------------------------------------
// `/contrato/<token>`

export type PublicContractPage =
  | { kind: 'not_found'; agencyName: string }
  | { kind: 'blocked'; agencyName: string; title: string; message: string; testId: string }
  | {
      kind: 'state';
      agencyName: string;
      title: string;
      message: string;
      number: string | null;
      state: Exclude<OpenContractLinkResult['state'], 'open'>;
      finalHref: string | null;
    }
  | { kind: 'open'; agencyName: string; view: PublicContractView; pdfHref: string };

export async function loadPublicContractPage(token: string): Promise<PublicContractPage> {
  const agencyName = (await getShellBranding()).name;
  let result: OpenContractLinkResult;
  try {
    result = await openContractLink(token);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return {
        kind: 'blocked',
        agencyName,
        title: CONTRACT_PUBLIC_MESSAGES.throttledTitle,
        message: CONTRACT_PUBLIC_MESSAGES.throttled(waitLabel(error.retryAfterSeconds)),
        testId: 'contract-throttled',
      };
    }
    if (error instanceof ServiceUnavailableError) {
      return {
        kind: 'blocked',
        agencyName,
        title: CONTRACT_PUBLIC_MESSAGES.serviceDownTitle,
        message: CONTRACT_PUBLIC_MESSAGES.serviceDown,
        testId: 'contract-service-down',
      };
    }
    if (error instanceof ContractIntegrityError) {
      logger.warn({ path: 'contrato' }, 'Comercial: página do contrato sem o documento');
      return {
        kind: 'blocked',
        agencyName,
        title: CONTRACT_PUBLIC_MESSAGES.integrityTitle,
        message: error.message,
        testId: 'contract-integrity',
      };
    }
    throw error;
  }
  if (result.state === 'not_found') {
    return { kind: 'not_found', agencyName };
  }
  if (result.state === 'open') {
    return {
      kind: 'open',
      agencyName,
      view: result.view,
      pdfHref: COMMERCIAL_ROUTES.publicContractPdf(token),
    };
  }
  return {
    kind: 'state',
    agencyName,
    title: CONTRACT_PUBLIC_MESSAGES.stateTitles[result.state],
    message: result.message,
    number: result.number,
    state: result.state,
    finalHref:
      result.state === 'signed' && result.finalReady
        ? COMMERCIAL_ROUTES.publicContractPdf(token)
        : null,
  };
}

// ---------------------------------------------------------------------------
// Funções prontas das Server Actions (link e portal)

export type ContractCodeData = Pick<
  SignatureCodeSent,
  'challengeUlid' | 'maskedEmail' | 'message' | 'resendInSeconds'
>;

export interface ContractSignedData {
  message: string;
  number: string;
  completed: boolean;
  maskedEmail: string;
  signedDate: string;
  signedTime: string;
}

function checked(formData: FormData, name: string): true | undefined {
  const value = formData.get(name);
  return value === 'on' || value === 'true' || value === '1' ? true : undefined;
}

function codeRequestInput(formData: FormData) {
  return {
    documentConfirm: formText(formData, F.documentConfirm) ?? '',
    readConfirmed: checked(formData, F.readConfirmed),
    esignConfirmed: checked(formData, F.esignConfirmed),
    contentSha256: formText(formData, F.contentSha256),
  };
}

function codeData(sent: SignatureCodeSent): ContractCodeData {
  return {
    challengeUlid: sent.challengeUlid,
    maskedEmail: sent.maskedEmail,
    message: sent.message,
    resendInSeconds: sent.resendInSeconds,
  };
}

function signedData(done: SignatureDone): ContractSignedData {
  const when = agencyDateTimeBr(new Date(done.signedAt));
  return {
    message: done.message,
    number: done.number,
    completed: done.completed,
    maskedEmail: done.maskedEmail,
    signedDate: when.date,
    signedTime: when.time,
  };
}

function confirmInput(formData: FormData) {
  return {
    challengeUlid: formText(formData, F.challengeUlid),
    code: (formText(formData, F.code) ?? '').replace(/\D/g, ''),
  };
}

const typed = (formData: FormData) => ({
  documentConfirm: formText(formData, F.documentConfirm) ?? '',
});

/** Link: "Enviar código" (CPF conferido, caixas marcadas, o hash mostrado). */
export async function requestContractCodeByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult<ContractCodeData>> {
  try {
    const sent = await requestSignatureCode(token, codeRequestInput(formData));
    return { ok: true, message: sent.message, data: codeData(sent) };
  } catch (error) {
    return actionFailure(error, { values: typed(formData) });
  }
}

/** Link: "Confirmar assinatura". */
export async function confirmContractByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult<ContractSignedData>> {
  try {
    const done = await confirmSignature(token, confirmInput(formData));
    return { ok: true, message: done.message, data: signedData(done) };
  } catch (error) {
    return actionFailure(error);
  }
}

/** Link: "Não vou assinar" (motivo opcional). */
export async function declineContractByLink(
  token: string,
  formData: FormData,
): Promise<ActionResult> {
  const reason = formText(formData, F.reason) ?? '';
  try {
    const result = await declineSignature(token, { reason });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { reason } });
  }
}

/** Portal: "Enviar código" (o código vai para o e-mail da conta, que é o do signatário). */
export async function requestContractCodeInPortal(
  contractUlid: string,
  formData: FormData,
): Promise<ActionResult<ContractCodeData>> {
  try {
    const ctx = await getRequestContext();
    const sent = await requestPortalSignatureCode(ctx, {
      ...codeRequestInput(formData),
      contractUlid,
    });
    return { ok: true, message: sent.message, data: codeData(sent) };
  } catch (error) {
    return actionFailure(error, { values: typed(formData) });
  }
}

/** Portal: "Confirmar assinatura". */
export async function confirmContractInPortal(
  contractUlid: string,
  formData: FormData,
): Promise<ActionResult<ContractSignedData>> {
  try {
    const ctx = await getRequestContext();
    const done = await signContractInPortal(ctx, { ...confirmInput(formData), contractUlid });
    return { ok: true, message: done.message, data: signedData(done) };
  } catch (error) {
    return actionFailure(error);
  }
}

// ---------------------------------------------------------------------------
// `/verificar/<código>`

export type VerifyPage =
  | { kind: 'blocked'; title: string; message: string }
  | { kind: 'result'; document: VerifiedDocument };

export async function loadVerifyPage(code: string): Promise<VerifyPage> {
  try {
    return { kind: 'result', document: await verifyDocument(code) };
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return {
        kind: 'blocked',
        title: CONTRACT_PUBLIC_MESSAGES.throttledTitle,
        message: CONTRACT_PUBLIC_MESSAGES.throttled(waitLabel(error.retryAfterSeconds)),
      };
    }
    if (error instanceof ServiceUnavailableError) {
      return {
        kind: 'blocked',
        title: CONTRACT_PUBLIC_MESSAGES.verifyDownTitle,
        message: CONTRACT_PUBLIC_MESSAGES.verifyDown,
      };
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Portal: aba "Contratos" e o cartão do "Seu painel"

export interface PortalContractRow {
  ulid: string;
  number: string;
  title: string;
  status: PortalContractStatus;
  statusLabel: string;
  clientName: string | null;
  dateLine: string | null;
  href: string;
  awaitingYou: boolean;
}

function portalStatusOf(input: {
  status: ContractStatus;
  agencySigned: boolean;
  mineSigned: boolean;
}): PortalContractStatus {
  switch (input.status) {
    case ContractStatus.Signed:
      return 'signed';
    case ContractStatus.Canceled:
      return 'canceled';
    default:
      if (!input.agencySigned) return 'waiting_agency';
      return input.mineSigned ? 'waiting_others' : 'open';
  }
}

async function portalContractRows(ctx: RequestContext): Promise<PortalContractRow[]> {
  if (!isClient(ctx) || !can(ctx, contractPolicy, 'viewAny')) {
    return [];
  }
  const db = getDb();
  const rows = await db
    .select({ contract: contracts, clientName: clients.name })
    .from(contracts)
    .innerJoin(clients, eq(clients.id, contracts.clientId))
    .where(
      and(
        tenantScope(ctx, contracts.clientId),
        isNull(clients.deletedAt),
        ne(contracts.status, ContractStatus.Draft),
      ),
    )
    .orderBy(desc(contracts.id));
  const visible = rows.filter(({ contract }) =>
    can(ctx, contractPolicy, 'view', contractRecordOf(contract)),
  );
  const accountEmail = (ctx.user?.email ?? '').trim().toLowerCase();
  const showClient = new Set(visible.map(({ contract }) => contract.clientId)).size > 1;
  const out: PortalContractRow[] = [];
  for (const { contract, clientName } of visible) {
    const number = documentNumberOf('contract', contract);
    if (number === null) {
      continue;
    }
    const [version] = await db
      .select()
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.contractId, contract.id),
          eq(contractVersions.version, contract.signedVersion ?? contract.currentVersion),
        ),
      )
      .limit(1);
    const signers =
      version === undefined
        ? []
        : await db
            .select()
            .from(contractSigners)
            .where(eq(contractSigners.contractVersionId, version.id));
    const agency = signers.find((row) => row.party === SignerParty.Contratada);
    const contratante = signers.find((row) => row.party === SignerParty.Contratante);
    const mine =
      contratante !== undefined && contratante.email.trim().toLowerCase() === accountEmail;
    const status = portalStatusOf({
      status: contract.status,
      agencySigned: agency?.status === SignerStatus.Signed,
      mineSigned: contratante?.status === SignerStatus.Signed,
    });
    const completed = version?.completedAt ?? null;
    out.push({
      ulid: contract.ulid,
      number,
      title: contract.title,
      status,
      statusLabel: PORTAL_CONTRACT_STATUS_LABELS[status],
      clientName: showClient ? clientName : null,
      dateLine:
        completed === null
          ? null
          : CONTRACT_PUBLIC_MESSAGES.signedOn(agencyDateTimeBr(completed).date),
      href: COMMERCIAL_ROUTES.portalContract(contract.ulid),
      awaitingYou:
        status === 'open' &&
        mine &&
        contratante !== undefined &&
        contractPolicy.signInPortal(ctx, contractRecordOf(contract), contratante),
    });
  }
  return out;
}

/** Aba "Contratos" de `/portal/contratos`. */
export async function listPortalContracts(ctx: RequestContext): Promise<PortalContractRow[]> {
  return portalContractRows(ctx);
}

/** Contratos que esperam a assinatura de quem está logado (o cartão do "Seu painel"). */
export async function portalContractsAwaitingYou(
  ctx: RequestContext,
): Promise<PortalContractRow[]> {
  return (await portalContractRows(ctx)).filter((row) => row.awaitingYou);
}

export interface PortalContractPage {
  detail: PortalContractDetail;
  statusLabel: string;
  documentHtml: string | null;
  pdfHref: string;
  completedLine: string | null;
}

/** `/portal/contratos/[ulid]` (403 de outro cliente; rascunho → 403 pela policy). */
export const loadPortalContractPage = memoizePerRequest(
  async (ctx: RequestContext, ulid: string): Promise<PortalContractPage> => {
    const detail = await portalContractDetail(ctx, ulid);
    const mine = detail.signers.find((signer) => signer.party === SignerParty.Contratante);
    const status = portalStatusOf({
      status: detail.status,
      agencySigned: detail.signers.some(
        (signer) =>
          signer.party === SignerParty.Contratada && signer.status === SignerStatus.Signed,
      ),
      mineSigned: mine?.status === SignerStatus.Signed,
    });
    const completed =
      detail.completedAt === null ? null : agencyDateTimeBr(new Date(detail.completedAt));
    return {
      detail,
      statusLabel: PORTAL_CONTRACT_STATUS_LABELS[status],
      documentHtml: detail.documentHtml,
      pdfHref: COMMERCIAL_ROUTES.portalContractPdf(detail.contractUlid),
      completedLine:
        completed === null
          ? null
          : CONTRACT_PUBLIC_MESSAGES.completedLine(completed.date, completed.time),
    };
  },
);

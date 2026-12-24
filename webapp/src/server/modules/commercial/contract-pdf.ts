import 'server-only';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { contractPolicy } from '@/server/authz/policies/contract';
import { assertCan, isAgency, isClient } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { contractSigners, contracts, contractVersions } from '@/server/db/schema';
import { renderBrandPdf } from '@/server/documents/render';
import { enqueue, type JobData, JobName, jobIdFor } from '@/server/jobs/queues';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import type { Logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { PdfRenderError } from '@/server/modules/reports/pdf';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { formatVerificationCode } from '@/shared/commercial-view';
import {
  CommercialActorKind,
  CommercialEventType,
  CommercialPdfStatus,
  ContractStatus,
  ContractVersionStatus,
  SignerStatus,
} from '@/shared/enums';
import {
  CONTRACT_FLOW_MESSAGES,
  contractDocumentsFolder,
  contractFinalFilename,
  contractFinalPdfName,
  contractPdfFilename,
  contractVersionPdfName,
} from '@/shared/rules/commercial/contract-flow';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { documentCodeOf } from '@/shared/rules/commercial/quote-flow';
import { sha256Hex } from '@/shared/rules/evidence';
import { regenerateContractPdfSchema } from '@/shared/schemas/commercial';
import { contractRecordOf, verifyAddressText, verifyCodeUrl } from './contract-data';
import type { ContractDocumentSnapshot } from './documents/contract-html';
import { buildEvidencePages } from './documents/evidence-html';
import {
  appendCommercialEvent,
  contractDocumentKey,
  listCommercialEvents,
  verifyCommercialTrail,
} from './events';
import { flushQuoteOutbox } from './notify';
import { documentNumberOf } from './numbering';
import { loadQuoteParty } from './quote-data';
import {
  type ContractRow,
  type ContractVersionRow,
  findContractByUlid,
  findQuoteById,
  lockContract,
  lockContractVersion,
  lockQuote,
} from './records';

/**
 * PDFs do contrato (ESPEC-FASES-2-4, A.7, G.2.4, G.2.8 e G.7; passo C7b): o da versão enviada
 * para assinatura (`contract_version`) e o **final assinado** com a página de evidências
 * (`contract_final`), no job `render-commercial-pdf` (fila `reports`, à frente do mensal).
 *
 * Idempotente: `ready` com o arquivo no disco sai sem refazer. Gera **fora da transação** a partir
 * do HTML congelado, conferido contra o `content_sha256`; o final junta as evidências (signatários
 * com IP, navegador, hora e e-mail confirmado; a trilha encadeada conferida com as âncoras dos
 * signatários; o código de verificação e o endereço da verificação pública). Grava `v<n>-<sha8>.pdf`
 * ou `final-<sha8>.pdf` e, numa transação curta na ordem global (orçamento → contrato → versão),
 * caminho e hash **uma vez só** (o trigger recusa trocar). No final, grava
 * `contract.final_pdf_generated` e, depois do commit, manda o `contract-signed` com o anexo a todos
 * os signatários. `PdfRenderError` → `failed` com o tipo da falha (vai para "Jobs falhados").
 */

type RenderData = JobData<typeof JobName.RenderCommercialPdf>;
type ContractRenderKind = 'contract_version' | 'contract_final';

export interface RenderContractPdfResult {
  outcome: 'ready' | 'already_ready' | 'gone';
}

export function isContractPdfKind(kind: RenderData['kind']): kind is ContractRenderKind {
  return kind === 'contract_version' || kind === 'contract_final';
}

async function fileExists(path: string | null): Promise<boolean> {
  return path !== null && (await getStorage().stat(path)) !== null;
}

function assertIntegrity(version: ContractVersionRow): string {
  if (
    version.documentHtml === null ||
    version.contentSha256 === null ||
    sha256Hex(version.documentHtml) !== version.contentSha256
  ) {
    throw new Error('O HTML guardado do contrato não confere com o hash (integridade).');
  }
  return version.documentHtml;
}

async function loadVersion(id: number) {
  const [row] = await getDb()
    .select({ version: contractVersions, contract: contracts })
    .from(contractVersions)
    .innerJoin(contracts, eq(contracts.id, contractVersions.contractId))
    .where(eq(contractVersions.id, id))
    .limit(1);
  return row ?? null;
}

/** Grava caminho e hash uma vez só, na ordem global; `false` se a linha mudou ou sumiu. */
async function saveOnce(
  contract: Pick<ContractRow, 'id' | 'ulid' | 'quoteId'>,
  version: Pick<ContractVersionRow, 'id' | 'ulid' | 'version' | 'contentSha256'>,
  kind: ContractRenderKind,
  file: { path: string; sha256: string },
): Promise<boolean> {
  return withTransaction(async (tx) => {
    try {
      await lockQuote(tx, contract.quoteId);
      await lockContract(tx, contract.id);
      const locked = await lockContractVersion(tx, version.id);
      if (locked.contentSha256 !== version.contentSha256) {
        return false;
      }
      if (kind === 'contract_version') {
        if (locked.pdfSha256 !== null) {
          return false;
        }
        await tx
          .update(contractVersions)
          .set({
            pdfPath: file.path,
            pdfSha256: file.sha256,
            pdfStatus: CommercialPdfStatus.Ready,
            pdfError: null,
          })
          .where(eq(contractVersions.id, version.id));
        return true;
      }
      if (locked.finalPdfSha256 !== null || locked.status !== ContractVersionStatus.Signed) {
        return false;
      }
      await tx
        .update(contractVersions)
        .set({
          finalPdfPath: file.path,
          finalPdfSha256: file.sha256,
          finalPdfStatus: CommercialPdfStatus.Ready,
          finalPdfError: null,
        })
        .where(eq(contractVersions.id, version.id));
      await appendCommercialEvent(tx, {
        documentKey: contractDocumentKey(contract.ulid),
        type: CommercialEventType.ContractFinalPdfGenerated,
        actor: { kind: CommercialActorKind.System, label: 'Sistema' },
        data: { version: version.version, versionUlid: version.ulid, finalPdfSha256: file.sha256 },
        refs: { contractId: contract.id },
      });
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) {
        return false;
      }
      throw error;
    }
  });
}

async function renderVersionPdf(id: number, logger: Logger): Promise<RenderContractPdfResult> {
  const row = await loadVersion(id);
  if (row === null || row.version.frozenAt === null) {
    return { outcome: 'gone' };
  }
  const { version, contract } = row;
  if (version.pdfStatus === CommercialPdfStatus.Ready && (await fileExists(version.pdfPath))) {
    return { outcome: 'already_ready' };
  }
  const number = documentNumberOf('contract', contract);
  if (number === null) {
    return { outcome: 'gone' };
  }
  const html = assertIntegrity(version);
  const rendered = await renderBrandPdf({
    fragment: html,
    reference: `CONTRATO ${number} v${version.version}`,
    code: documentCodeOf(version.contentSha256 ?? '', 2),
    paper: true,
    title: `Contrato ${number}`,
  });
  if (rendered.blockedRequests.length > 0) {
    logger.warn(
      { blocked: rendered.blockedRequests.length },
      'PDF do contrato tentou buscar algo de fora',
    );
  }
  const path = `${contractDocumentsFolder(contract.clientId, contract.ulid)}/${contractVersionPdfName(version.version, rendered.sha256)}`;
  const storage = getStorage();
  await storage.write(path, rendered.pdf);
  const saved = await saveOnce(contract, version, 'contract_version', {
    path,
    sha256: rendered.sha256,
  });
  if (!saved) {
    await storage.delete(path);
    return { outcome: 'already_ready' };
  }
  return { outcome: 'ready' };
}

/** O HTML das páginas de evidências do contrato concluído (com a trilha conferida agora). */
export async function contractEvidenceHtml(
  contract: ContractRow,
  version: ContractVersionRow,
): Promise<string> {
  const number = documentNumberOf('contract', contract) ?? '';
  const signers = await getDb()
    .select()
    .from(contractSigners)
    .where(
      and(
        eq(contractSigners.contractVersionId, version.id),
        eq(contractSigners.status, SignerStatus.Signed),
      ),
    )
    .orderBy(asc(contractSigners.signOrder), asc(contractSigners.id));
  const documentKey = contractDocumentKey(contract.ulid);
  const events = await listCommercialEvents(getDb(), documentKey);
  const anchors = signers
    .filter((signer) => signer.eventHash !== null)
    .map((signer) => ({ hash: signer.eventHash as string }));
  const chain = await verifyCommercialTrail(getDb(), documentKey, anchors);
  const snapshot = (version.snapshot ?? {}) as Partial<ContractDocumentSnapshot>;
  return buildEvidencePages({
    contractNumber: number,
    version: version.version,
    quoteNumber: snapshot.quoteNumber ?? '',
    quoteVersion: snapshot.quoteVersion ?? 0,
    verificationCode: formatVerificationCode(version.verificationCode ?? ''),
    contentSha256: version.contentSha256 ?? '',
    versionPdfSha256: version.pdfSha256,
    signers: signers.map((signer) => ({
      party: signer.party,
      name: signer.name,
      document: signer.document,
      roleTitle: signer.roleTitle,
      email: signer.email,
      signedAt: signer.signedAt ?? version.completedAt ?? new Date(0),
      emailVerifiedAt: signer.emailVerifiedAt,
      ip: signer.ip,
      userAgent: signer.userAgent,
      eventHash: signer.eventHash,
    })),
    events: events.map((event) => ({
      seq: event.seq,
      type: event.type,
      actorLabel: event.actorLabel,
      occurredAt: event.occurredAt,
      hash: event.hash,
    })),
    chainIntact: chain.ok,
    verifyAddress: verifyAddressText(),
  });
}

async function renderFinalPdf(id: number, logger: Logger): Promise<RenderContractPdfResult> {
  const row = await loadVersion(id);
  if (
    row === null ||
    row.version.status !== ContractVersionStatus.Signed ||
    row.version.completedAt === null ||
    row.contract.status !== ContractStatus.Signed
  ) {
    return { outcome: 'gone' };
  }
  const { version, contract } = row;
  if (
    version.finalPdfStatus === CommercialPdfStatus.Ready &&
    (await fileExists(version.finalPdfPath))
  ) {
    return { outcome: 'already_ready' };
  }
  const number = documentNumberOf('contract', contract);
  if (number === null) {
    return { outcome: 'gone' };
  }
  const html = assertIntegrity(version);
  const evidence = await contractEvidenceHtml(contract, version);
  const rendered = await renderBrandPdf({
    fragment: `${html}\n${evidence}`,
    reference: `CONTRATO ${number} v${version.version} · assinado`,
    code: formatVerificationCode(version.verificationCode ?? ''),
    paper: true,
    title: `Contrato ${number} (assinado)`,
  });
  if (rendered.blockedRequests.length > 0) {
    logger.warn(
      { blocked: rendered.blockedRequests.length },
      'PDF final do contrato tentou buscar algo de fora',
    );
  }
  const path = `${contractDocumentsFolder(contract.clientId, contract.ulid)}/${contractFinalPdfName(rendered.sha256)}`;
  const storage = getStorage();
  await storage.write(path, rendered.pdf);
  const saved = await saveOnce(contract, version, 'contract_final', {
    path,
    sha256: rendered.sha256,
  });
  if (!saved) {
    await storage.delete(path);
    return { outcome: 'already_ready' };
  }
  await queueSignedMails(
    contract,
    { ...version, finalPdfPath: path, finalPdfSha256: rendered.sha256 },
    number,
  );
  return { outcome: 'ready' };
}

/** O `contract-signed` com o PDF final anexo, para cada signatário (depois do commit). */
async function queueSignedMails(
  contract: ContractRow,
  version: ContractVersionRow,
  number: string,
): Promise<void> {
  const quote = await findQuoteById(contract.quoteId).catch(() => null);
  if (quote === null || version.finalPdfPath === null || version.finalPdfSha256 === null) {
    return;
  }
  const party = await loadQuoteParty(getDb(), quote);
  const client = party.client;
  if (client === null) {
    return;
  }
  const signers = await getDb()
    .select()
    .from(contractSigners)
    .where(
      and(
        eq(contractSigners.contractVersionId, version.id),
        eq(contractSigners.status, SignerStatus.Signed),
      ),
    );
  const code = version.verificationCode ?? '';
  const outbox = new MailOutbox();
  for (const signer of signers) {
    outbox.add(
      'contract-signed',
      signer.email,
      {
        clientName: client.name,
        contractUlid: contract.ulid,
        number,
        recipientName: signer.name,
        version: version.version,
        completedAt: (version.completedAt ?? new Date()).toISOString(),
        finalPdfSha256: version.finalPdfSha256,
        verificationCode: formatVerificationCode(code),
        verifyUrl: verifyCodeUrl(code),
        attachment: { storagePath: version.finalPdfPath, filename: contractFinalFilename(number) },
      },
      { clientUlid: client.ulid },
    );
  }
  await flushQuoteOutbox(outbox, contract.ulid, 'PDF final do contrato');
}

async function markFailed(data: RenderData, kind: string): Promise<void> {
  await withTransaction(async (tx) => {
    if (data.kind === 'contract_version') {
      await tx
        .update(contractVersions)
        .set({ pdfStatus: CommercialPdfStatus.Failed, pdfError: kind })
        .where(
          and(
            eq(contractVersions.id, data.id),
            inArray(contractVersions.pdfStatus, ['pending', 'failed']),
          ),
        );
    } else {
      await tx
        .update(contractVersions)
        .set({ finalPdfStatus: CommercialPdfStatus.Failed, finalPdfError: kind })
        .where(
          and(
            eq(contractVersions.id, data.id),
            inArray(contractVersions.finalPdfStatus, ['pending', 'failed']),
          ),
        );
    }
  });
}

/** Processador do `render-commercial-pdf` para os PDFs do contrato. */
export async function renderContractPdf(
  data: RenderData,
  logger: Logger,
): Promise<RenderContractPdfResult> {
  try {
    return data.kind === 'contract_version'
      ? await renderVersionPdf(data.id, logger)
      : await renderFinalPdf(data.id, logger);
  } catch (error) {
    if (error instanceof PdfRenderError) {
      logger.error({ kind: error.kind, pdf: data.kind }, 'PDF do contrato não foi gerado');
      await markFailed(data, error.kind);
    }
    throw error;
  }
}

/** "Tentar de novo" num PDF do contrato falhado: `failed` → `pending` antes de reenfileirar. */
export async function reopenFailedContractPdf(data: RenderData): Promise<'reopened' | 'resolved'> {
  const reopened =
    data.kind === 'contract_version'
      ? await getDb()
          .update(contractVersions)
          .set({ pdfStatus: CommercialPdfStatus.Pending, pdfError: null })
          .where(
            and(
              eq(contractVersions.id, data.id),
              eq(contractVersions.pdfStatus, CommercialPdfStatus.Failed),
            ),
          )
          .returning({ id: contractVersions.id })
      : await getDb()
          .update(contractVersions)
          .set({ finalPdfStatus: CommercialPdfStatus.Pending, finalPdfError: null })
          .where(
            and(
              eq(contractVersions.id, data.id),
              eq(contractVersions.finalPdfStatus, CommercialPdfStatus.Failed),
            ),
          )
          .returning({ id: contractVersions.id });
  return reopened.length > 0 ? 'reopened' : 'resolved';
}

// ---------------------------------------------------------------------------
// "Gerar PDF de novo" (tela do contrato)

export async function regenerateContractPdf(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(regenerateContractPdfSchema, input);
  const contract = await findContractByUlid(data.contractUlid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(contract));
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const version = await liveVersionOf(contract, data.kind);
  if (data.kind === 'assinado') {
    if (version === null || version.status !== ContractVersionStatus.Signed) {
      throw new ConflictError(CONTRACT_FLOW_MESSAGES.finalPdfNotSigned);
    }
    if (version.finalPdfStatus === CommercialPdfStatus.Ready) {
      return { message: CONTRACT_FLOW_MESSAGES.pdfAlreadyReady };
    }
    await getDb()
      .update(contractVersions)
      .set({ finalPdfStatus: CommercialPdfStatus.Pending, finalPdfError: null })
      .where(
        and(
          eq(contractVersions.id, version.id),
          inArray(contractVersions.finalPdfStatus, ['failed', 'none']),
        ),
      );
  } else {
    if (version === null || version.frozenAt === null) {
      throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
    }
    if (version.pdfStatus === CommercialPdfStatus.Ready) {
      return { message: CONTRACT_FLOW_MESSAGES.pdfAlreadyReady };
    }
    await getDb()
      .update(contractVersions)
      .set({ pdfStatus: CommercialPdfStatus.Pending, pdfError: null })
      .where(
        and(
          eq(contractVersions.id, version.id),
          inArray(contractVersions.pdfStatus, ['failed', 'none']),
        ),
      );
  }
  const kind = data.kind === 'assinado' ? 'contract_final' : 'contract_version';
  await enqueue(
    JobName.RenderCommercialPdf,
    { kind, id: version.id },
    {
      jobId: jobIdFor(JobName.RenderCommercialPdf, kind, version.id, Date.now()),
      priority: REPORT_JOB_PRIORITY.onDemand,
    },
  );
  return { message: CONTRACT_FLOW_MESSAGES.pdfRegenerating };
}

// ---------------------------------------------------------------------------
// Entrega (route handlers)

export interface ContractPdfFile {
  relativePath: string;
  info: StoredFileInfo;
  filename: string;
}

async function storedPdf(path: string | null, filename: string): Promise<ContractPdfFile> {
  const info = path === null ? null : await getStorage().stat(path);
  if (path === null || info === null) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfNotReady);
  }
  return { relativePath: path, info, filename };
}

/** O PDF (pronto) da versão enviada para assinatura, ou 409 com o texto. */
export function versionPdfOrConflict(
  version: ContractVersionRow,
  number: string,
): Promise<ContractPdfFile> {
  if (version.pdfStatus === CommercialPdfStatus.Failed) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfFailed);
  }
  if (version.pdfStatus !== CommercialPdfStatus.Ready) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfNotReady);
  }
  return storedPdf(version.pdfPath, contractPdfFilename(number, version.version));
}

/** O PDF final assinado (pronto), ou 409 com o texto (em preparo ou falho). */
export function finalPdfOrConflict(
  version: ContractVersionRow,
  number: string,
): Promise<ContractPdfFile> {
  if (version.status !== ContractVersionStatus.Signed) {
    throw new ConflictError(CONTRACT_FLOW_MESSAGES.finalPdfNotSigned);
  }
  if (version.finalPdfStatus === CommercialPdfStatus.Failed) {
    throw new ConflictError(CONTRACT_FLOW_MESSAGES.finalPdfFailed);
  }
  if (version.finalPdfStatus !== CommercialPdfStatus.Ready) {
    throw new ConflictError(COMMERCIAL_MESSAGES.contract.finalPdfPreparing);
  }
  return storedPdf(version.finalPdfPath, contractFinalFilename(number));
}

/** A versão que vale: a assinada (`signed_version`) ou a viva (`current_version`). */
async function liveVersionOf(
  contract: ContractRow,
  kind: 'enviado' | 'assinado',
): Promise<ContractVersionRow | null> {
  const wanted =
    kind === 'assinado' || (contract.status === ContractStatus.Signed && contract.signedVersion)
      ? (contract.signedVersion ?? contract.currentVersion)
      : contract.currentVersion;
  const [version] = await getDb()
    .select()
    .from(contractVersions)
    .where(and(eq(contractVersions.contractId, contract.id), eq(contractVersions.version, wanted)))
    .limit(1);
  return version ?? null;
}

/**
 * `GET /api/comercial/contratos/[ulid]/pdf?tipo=enviado|assinado` (agência) e
 * `GET /api/portal/contratos/[ulid]/pdf` (portal, `tipo` padrão: o assinado quando existe):
 * `assinado` exige o contrato concluído (`downloadFinal`); `enviado` entrega a versão viva enviada
 * (rascunho → 404). PDF em preparo ou falho → 409 com o texto.
 */
export async function resolveContractPdf(
  ctx: RequestContext,
  contractUlid: string,
  tipo: string | null,
): Promise<ContractPdfFile> {
  const contract = await findContractByUlid(contractUlid);
  assertCan(ctx, contractPolicy, 'view', contractRecordOf(contract));
  const number = documentNumberOf('contract', contract);
  if (number === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  const kind: 'enviado' | 'assinado' =
    tipo === 'assinado' || tipo === 'enviado'
      ? tipo
      : contract.status === ContractStatus.Signed
        ? 'assinado'
        : 'enviado';
  if (kind === 'assinado') {
    assertCan(ctx, contractPolicy, 'downloadFinal', contractRecordOf(contract));
  }
  const version = await liveVersionOf(contract, kind);
  if (version === null || version.frozenAt === null) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  if (isClient(ctx) && version.status === ContractVersionStatus.Draft) {
    throw new NotFoundError(CONTRACT_FLOW_MESSAGES.versionNotFound);
  }
  return kind === 'assinado'
    ? finalPdfOrConflict(version, number)
    : versionPdfOrConflict(version, number);
}

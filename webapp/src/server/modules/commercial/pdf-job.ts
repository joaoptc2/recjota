import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { RequestContext } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan, isAgency } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialLeads, quoteAcceptances, quoteVersions, users } from '@/server/db/schema';
import { enqueue, type JobData, JobName, jobIdFor } from '@/server/jobs/queues';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import type { Logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { REPORT_JOB_PRIORITY } from '@/server/modules/reports/records';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { CommercialPdfStatus, QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  documentCodeOf,
  QUOTE_FLOW_MESSAGES,
  quoteDocumentsFolder,
  quotePdfFilename,
  quoteReceiptFilename,
  quoteReceiptPdfName,
  quoteVersionPdfName,
} from '@/shared/rules/commercial/quote-flow';
import { sha256Hex } from '@/shared/rules/evidence';
import { isContractPdfKind, renderContractPdf, reopenFailedContractPdf } from './contract-pdf';
import { buildAcceptanceReceipt } from './documents/evidence-html';
import { documentNumberOf } from './numbering';
import {
  findQuoteById,
  findQuoteByUlid,
  lockQuote,
  lockQuoteVersion,
  type QuoteAcceptanceRow,
  type QuoteRow,
  type QuoteVersionRow,
  quoteRecordOf,
} from './records';

/**
 * PDF dos documentos do orçamento (ESPEC-FASES-2-4, A.7 e G.7; passo C5): o job
 * `render-commercial-pdf` na fila `reports` (um Chromium por vez, à frente do relatório mensal),
 * "Gerar PDF de novo", o ramo de "Tentar de novo" e a entrega pelos route handlers.
 *
 * O job é idempotente: `ready` com o arquivo no disco sai sem refazer. Gera **fora da transação** a
 * partir do HTML guardado, conferido contra o `content_sha256` (o comprovante junta o bloco do
 * aceite), grava `v<n>-<sha8>.pdf` (ou `comprovante-<aceite>.pdf`) e, numa transação curta na ordem
 * global (orçamento → versão), grava caminho e hash **uma vez só** (o trigger recusa trocar) e
 * `ready`. `PdfRenderError` → `failed` com o tipo da falha e o job falha (vai para "Jobs falhados").
 * Orçamento apagado no meio (cliente excluído, contato apagado) → o arquivo novo some e o job sai.
 */

type RenderData = JobData<typeof JobName.RenderCommercialPdf>;

export interface RenderCommercialPdfResult {
  outcome: 'ready' | 'already_ready' | 'gone';
}

async function folderOf(quote: QuoteRow): Promise<string> {
  let leadUlid: string | null = null;
  if (quote.clientId === null && quote.leadId !== null) {
    const [lead] = await getDb()
      .select({ ulid: commercialLeads.ulid })
      .from(commercialLeads)
      .where(eq(commercialLeads.id, quote.leadId))
      .limit(1);
    leadUlid = lead?.ulid ?? null;
  }
  return quoteDocumentsFolder({ clientId: quote.clientId, leadUlid, quoteUlid: quote.ulid });
}

function assertIntegrity(version: QuoteVersionRow): string {
  if (
    version.documentHtml === null ||
    version.contentSha256 === null ||
    sha256Hex(version.documentHtml) !== version.contentSha256
  ) {
    throw new Error('O HTML guardado do orçamento não confere com o hash (integridade).');
  }
  return version.documentHtml;
}

async function fileExists(path: string | null): Promise<boolean> {
  return path !== null && (await getStorage().stat(path)) !== null;
}

async function markFailed(data: RenderData, kind: string): Promise<void> {
  await withTransaction(async (tx) => {
    if (data.kind === 'quote_version') {
      await tx
        .update(quoteVersions)
        .set({ pdfStatus: CommercialPdfStatus.Failed, pdfError: kind })
        .where(
          and(
            eq(quoteVersions.id, data.id),
            inArray(quoteVersions.pdfStatus, ['pending', 'failed']),
          ),
        );
    } else {
      await tx
        .update(quoteAcceptances)
        .set({ receiptPdfStatus: CommercialPdfStatus.Failed })
        .where(
          and(
            eq(quoteAcceptances.id, data.id),
            inArray(quoteAcceptances.receiptPdfStatus, ['pending', 'failed']),
          ),
        );
    }
  });
}

async function renderVersion(id: number, logger: Logger): Promise<RenderCommercialPdfResult> {
  const [version] = await getDb()
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.id, id))
    .limit(1);
  if (version === undefined || version.frozenAt === null) {
    return { outcome: 'gone' };
  }
  if (version.pdfStatus === CommercialPdfStatus.Ready && (await fileExists(version.pdfPath))) {
    return { outcome: 'already_ready' };
  }
  const html = assertIntegrity(version);
  const quote = await findQuoteById(version.quoteId).catch(() => null);
  const number = quote === null ? null : documentNumberOf('quote', quote);
  if (quote === null || number === null) {
    return { outcome: 'gone' };
  }
  const { renderBrandPdf } = await loadRenderer();
  const rendered = await renderBrandPdf({
    fragment: html,
    reference: `${number} v${version.version}`,
    code: documentCodeOf(version.contentSha256 ?? '', 2),
    paper: true,
    title: `Orçamento ${number}`,
  });
  if (rendered.blockedRequests.length > 0) {
    logger.warn(
      { blocked: rendered.blockedRequests.length },
      'PDF do orçamento tentou buscar algo de fora',
    );
  }
  const path = `${await folderOf(quote)}/${quoteVersionPdfName(version.version, rendered.sha256)}`;
  const storage = getStorage();
  await storage.write(path, rendered.pdf);
  const saved = await withTransaction(async (tx) => {
    try {
      await lockQuote(tx, quote.id);
      const locked = await lockQuoteVersion(tx, version.id);
      if (locked.contentSha256 !== version.contentSha256 || locked.pdfSha256 !== null) {
        return false;
      }
      await tx
        .update(quoteVersions)
        .set({
          pdfPath: path,
          pdfSha256: rendered.sha256,
          pdfStatus: CommercialPdfStatus.Ready,
          pdfError: null,
        })
        .where(eq(quoteVersions.id, version.id));
      return true;
    } catch (error) {
      if (error instanceof NotFoundError) {
        return false;
      }
      throw error;
    }
  });
  if (!saved) {
    await storage.delete(path);
    return { outcome: 'already_ready' };
  }
  return { outcome: 'ready' };
}

async function renderReceipt(id: number, logger: Logger): Promise<RenderCommercialPdfResult> {
  const [acceptance] = await getDb()
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.id, id))
    .limit(1);
  if (acceptance === undefined) {
    return { outcome: 'gone' };
  }
  if (
    acceptance.receiptPdfStatus === CommercialPdfStatus.Ready &&
    (await fileExists(acceptance.receiptPdfPath))
  ) {
    return { outcome: 'already_ready' };
  }
  const [version] = await getDb()
    .select()
    .from(quoteVersions)
    .where(eq(quoteVersions.id, acceptance.quoteVersionId))
    .limit(1);
  const quote = await findQuoteById(acceptance.quoteId).catch(() => null);
  const number = quote === null ? null : documentNumberOf('quote', quote);
  if (version === undefined || quote === null || number === null) {
    return { outcome: 'gone' };
  }
  const html = assertIntegrity(version);
  let reportedByName = 'a agência';
  if (acceptance.reportedBy !== null) {
    const [person] = await getDb()
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, acceptance.reportedBy))
      .limit(1);
    reportedByName = person?.name ?? reportedByName;
  }
  const receipt = buildAcceptanceReceipt({
    quoteNumber: number,
    version: version.version,
    channel: acceptance.channel,
    acceptedAt: acceptance.acceptedAt,
    signerName: acceptance.signerName,
    signerDocument: acceptance.signerDocument,
    signerRole: acceptance.signerRole,
    represents: acceptance.represents,
    signerEmail: acceptance.signerEmail,
    emailVerified: acceptance.emailVerifiedAt !== null,
    ip: acceptance.ip,
    contentSha256: acceptance.contentSha256,
    reported:
      acceptance.reportedChannel === null
        ? null
        : {
            channel: acceptance.reportedChannel,
            reportedByName,
            note: acceptance.reportedNote,
            evidenceSha256: acceptance.reportedEvidenceSha256,
          },
  });
  const { renderBrandPdf } = await loadRenderer();
  const rendered = await renderBrandPdf({
    fragment: `${html}\n${receipt}`,
    reference: `${number} v${version.version} · comprovante`,
    code: documentCodeOf(acceptance.contentSha256, 2),
    paper: true,
    title: `Comprovante do orçamento ${number}`,
  });
  if (rendered.blockedRequests.length > 0) {
    logger.warn(
      { blocked: rendered.blockedRequests.length },
      'Comprovante tentou buscar algo de fora',
    );
  }
  const path = `${await folderOf(quote)}/${quoteReceiptPdfName(acceptance.ulid)}`;
  const storage = getStorage();
  await storage.write(path, rendered.pdf);
  const saved = await withTransaction(async (tx) => {
    try {
      await lockQuote(tx, quote.id);
    } catch (error) {
      if (error instanceof NotFoundError) {
        return false;
      }
      throw error;
    }
    const [locked] = await tx
      .select({ sha: quoteAcceptances.receiptPdfSha256 })
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.id, acceptance.id))
      .for('no key update')
      .limit(1);
    if (locked === undefined || locked.sha !== null) {
      return false;
    }
    await tx
      .update(quoteAcceptances)
      .set({
        receiptPdfPath: path,
        receiptPdfSha256: rendered.sha256,
        receiptPdfStatus: CommercialPdfStatus.Ready,
      })
      .where(eq(quoteAcceptances.id, acceptance.id));
    return true;
  });
  if (!saved) {
    await storage.delete(path);
    return { outcome: 'already_ready' };
  }
  return { outcome: 'ready' };
}

/**
 * O renderizador (Chromium pelo `playwright-core`) só carrega quando o job roda, no worker. O
 * servidor web importa este módulo para entregar os PDFs prontos (link do orçamento, portal,
 * "Tentar de novo" da Saúde) e não pode puxar o `playwright-core` ao carregar a página: o
 * standalone do Next não leva os arquivos que ele lê na importação, e a página quebrava inteira
 * (passo C11a, `docs/_notas/c11a.md`).
 */
async function loadRenderer() {
  const [{ renderBrandPdf }, { PdfRenderError }] = await Promise.all([
    import('@/server/documents/render'),
    import('@/server/modules/reports/pdf'),
  ]);
  return { renderBrandPdf, PdfRenderError };
}

/** Processador do job `render-commercial-pdf`. */
export async function renderCommercialPdf(
  data: RenderData,
  logger: Logger,
): Promise<RenderCommercialPdfResult> {
  if (isContractPdfKind(data.kind)) {
    // Contrato (passo C7b): versão enviada e PDF final com evidências; falha marcada lá.
    return renderContractPdf(data, logger);
  }
  try {
    return data.kind === 'quote_version'
      ? await renderVersion(data.id, logger)
      : await renderReceipt(data.id, logger);
  } catch (error) {
    const { PdfRenderError } = await loadRenderer();
    if (error instanceof PdfRenderError) {
      logger.error({ kind: error.kind, pdf: data.kind }, 'PDF do comercial não foi gerado');
      await markFailed(data, error.kind);
    }
    throw error;
  }
}

/**
 * "Tentar de novo" num `render-commercial-pdf` falhado: volta o PDF de `failed` para `pending`
 * antes de reenfileirar. Já pronto (ou a linha sumiu) → `resolved` (o job só sai da lista).
 */
export async function reopenFailedCommercialPdf(
  data: RenderData,
): Promise<'reopened' | 'resolved'> {
  if (isContractPdfKind(data.kind)) {
    return reopenFailedContractPdf(data);
  }
  const reopened =
    data.kind === 'quote_version'
      ? await getDb()
          .update(quoteVersions)
          .set({ pdfStatus: CommercialPdfStatus.Pending, pdfError: null })
          .where(
            and(
              eq(quoteVersions.id, data.id),
              eq(quoteVersions.pdfStatus, CommercialPdfStatus.Failed),
            ),
          )
          .returning({ id: quoteVersions.id })
      : await getDb()
          .update(quoteAcceptances)
          .set({ receiptPdfStatus: CommercialPdfStatus.Pending })
          .where(
            and(
              eq(quoteAcceptances.id, data.id),
              eq(quoteAcceptances.receiptPdfStatus, CommercialPdfStatus.Failed),
            ),
          )
          .returning({ id: quoteAcceptances.id });
  return reopened.length > 0 ? 'reopened' : 'resolved';
}

// ---------------------------------------------------------------------------
// "Gerar PDF de novo" (tela do orçamento)

const regenerateSchema = z.object({
  quoteUlid: z.string().trim().min(1),
  version: z.coerce.number().int().min(1),
});

export async function regenerateQuotePdf(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(regenerateSchema, input);
  const quote = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(quote));
  assertCan(ctx, quotePolicy, 'manageLinks', quoteRecordOf(quote));
  const [version] = await getDb()
    .select()
    .from(quoteVersions)
    .where(and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.version, data.version)))
    .limit(1);
  if (version === undefined || version.frozenAt === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  if (version.pdfStatus === CommercialPdfStatus.Ready) {
    return { message: QUOTE_FLOW_MESSAGES.pdfAlreadyReady };
  }
  await getDb()
    .update(quoteVersions)
    .set({ pdfStatus: CommercialPdfStatus.Pending, pdfError: null })
    .where(
      and(eq(quoteVersions.id, version.id), inArray(quoteVersions.pdfStatus, ['failed', 'none'])),
    );
  await enqueue(
    JobName.RenderCommercialPdf,
    { kind: 'quote_version', id: version.id },
    {
      jobId: jobIdFor(JobName.RenderCommercialPdf, 'quote_version', version.id, Date.now()),
      priority: REPORT_JOB_PRIORITY.onDemand,
    },
  );
  return { message: QUOTE_FLOW_MESSAGES.pdfRegenerating };
}

// ---------------------------------------------------------------------------
// Entrega (route handlers)

export interface QuotePdfFile {
  relativePath: string;
  info: StoredFileInfo;
  filename: string;
}

async function storedPdf(path: string | null, filename: string): Promise<QuotePdfFile> {
  const info = path === null ? null : await getStorage().stat(path);
  if (path === null || info === null) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfNotReady);
  }
  return { relativePath: path, info, filename };
}

export function versionPdfOrConflict(
  version: QuoteVersionRow,
  number: string,
): Promise<QuotePdfFile> {
  if (version.pdfStatus === CommercialPdfStatus.Failed) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfFailed);
  }
  if (version.pdfStatus !== CommercialPdfStatus.Ready) {
    throw new ConflictError(COMMERCIAL_MESSAGES.quote.pdfNotReady);
  }
  return storedPdf(version.pdfPath, quotePdfFilename(number, version.version));
}

/**
 * `GET /api/comercial/orcamentos/[ulid]/versoes/[versao]/pdf`: o PDF de uma versão enviada, para a
 * agência que alcança o orçamento (`downloadPdf`; o portal tem a rota dele, que só entrega a versão
 * viva). Rascunho ou versão inexistente → 404; PDF em preparo ou falho → 409 com o texto.
 */
export async function resolveQuoteVersionPdf(
  ctx: RequestContext,
  quoteUlid: string,
  versionNumber: string,
): Promise<QuotePdfFile> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'downloadPdf', quoteRecordOf(quote));
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const versionNo = /^\d{1,6}$/.test(versionNumber) ? Number(versionNumber) : Number.NaN;
  const number = documentNumberOf('quote', quote);
  const [version] = Number.isInteger(versionNo)
    ? await getDb()
        .select()
        .from(quoteVersions)
        .where(and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.version, versionNo)))
        .limit(1)
    : [];
  if (version === undefined || version.frozenAt === null || number === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  return versionPdfOrConflict(version, number);
}

async function acceptanceOf(quote: QuoteRow): Promise<QuoteAcceptanceRow | null> {
  const [acceptance] = await getDb()
    .select()
    .from(quoteAcceptances)
    .where(eq(quoteAcceptances.quoteId, quote.id))
    .limit(1);
  return acceptance ?? null;
}

/** O PDF do comprovante (pronto) de um aceite, ou 409 com o texto. */
export function receiptPdfOrConflict(
  acceptance: QuoteAcceptanceRow,
  number: string,
): Promise<QuotePdfFile> {
  if (acceptance.receiptPdfStatus === CommercialPdfStatus.Failed) {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.receiptFailed);
  }
  if (acceptance.receiptPdfStatus !== CommercialPdfStatus.Ready) {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.receiptNotReady);
  }
  return storedPdf(acceptance.receiptPdfPath, quoteReceiptFilename(number));
}

/**
 * `GET /api/comercial/orcamentos/[ulid]/comprovante`: o comprovante do aceite, para quem vê o
 * orçamento (agência que alcança, ou o `client_admin` do cliente). Sem aceite → 404.
 */
export async function resolveQuoteReceipt(
  ctx: RequestContext,
  quoteUlid: string,
): Promise<QuotePdfFile> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'downloadPdf', quoteRecordOf(quote));
  const acceptance = await acceptanceOf(quote);
  const number = documentNumberOf('quote', quote);
  if (acceptance === null || number === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.noReceipt);
  }
  return receiptPdfOrConflict(acceptance, number);
}

/**
 * `GET /api/portal/contratos/orcamentos/[ulid]/pdf`: no portal, só a versão que vale para o
 * cliente — a aceita, ou a enviada que espera resposta (nunca rascunho nem versão substituída).
 */
export async function resolvePortalQuotePdf(
  ctx: RequestContext,
  quoteUlid: string,
): Promise<QuotePdfFile> {
  const quote = await findQuoteByUlid(quoteUlid);
  assertCan(ctx, quotePolicy, 'downloadPdf', quoteRecordOf(quote));
  const number = documentNumberOf('quote', quote);
  const wanted =
    quote.status === QuoteStatus.Accepted && quote.acceptedVersion !== null
      ? and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.version, quote.acceptedVersion))
      : and(eq(quoteVersions.quoteId, quote.id), eq(quoteVersions.status, QuoteVersionStatus.Sent));
  const [version] = await getDb().select().from(quoteVersions).where(wanted).limit(1);
  if (version === undefined || number === null) {
    throw new NotFoundError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  return versionPdfOrConflict(version, number);
}

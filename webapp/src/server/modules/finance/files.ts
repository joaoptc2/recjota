import 'server-only';
import { and, eq } from 'drizzle-orm';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeFilePolicy, financeInvoicePolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { financeFiles, financeInvoices, financePayments } from '@/server/db/schema';
import {
  ATTACHMENT_FORMATS,
  type AttachmentTarget,
  type StoredAttachment,
} from '@/server/lib/attachment-formats';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import {
  FinanceEventEntity,
  FinanceEventType,
  FinanceFileKind,
  FinanceInvoiceStatus,
} from '@/shared/enums';
import {
  FINANCE_CORE_MESSAGES,
  FINANCE_FILE_LIMITS,
  financeFileDirectory,
  financeFileKindAllowed,
  financeUploadRules,
} from '@/shared/rules/finance-core';
import {
  financeFileRemoveSchema,
  financeFileVisibilitySchema,
} from '@/shared/schemas/finance-files';
import { financeActor, recordFinanceEvent } from './events';
import {
  type FinanceEntryRow,
  type FinanceFileRow,
  type FinanceInvoiceRow,
  fileRecordOf,
  findEntryByUlid,
  findFileByUlid,
  findInvoiceByUlid,
  invoiceRecordOf,
  lockEntryById,
} from './records';
import { assertManagesEntry, clientUlidOf, isUniqueViolation } from './shared';

/**
 * Arquivos do financeiro (ESPEC-FASES-2-4, A.12, H.3.2 e H.9; passo F4-4): comprovante, boleto e
 * outros no título; PDF e XML na nota. Entram pela porta única de anexos
 * (`POST /api/anexos/enviar?alvo=finance_entry|finance_invoice&id=<ulid>&tipo=<tipo>`), com:
 *
 * - **autorização antes de ler o corpo** (`authorize`): o dono por ULID (404), quem vê (403), o
 *   título anonimizado pela LGPD (409) e `finance.manage` (403); o `tipo` tem de ser do alvo (o
 *   título nunca leva arquivo de nota) e escolhe os tipos aceitos e o teto: PDF, JPEG, PNG e WebP
 *   até 10 MB; o PDF da nota só PDF; o XML da nota só XML, até 1 MB. `pagamento=<ulid>` liga o
 *   comprovante a um recebimento do mesmo título;
 * - **caminho por direção**: o a receber e a nota em `clients/<id>/financeiro/<ulid>.<ext>` (saem
 *   com o cliente); o a pagar em `agencia/financeiro/<AAAA>/<ulid>.<ext>` (ano da competência; fica
 *   com a agência);
 * - **registro na mesma requisição** (`register`): a linha de `finance_files` com o SHA-256 (o
 *   mesmo arquivo duas vezes no mesmo título → 409, pelo índice `(entry_id, sha256)`; na nota, pela
 *   consulta), o evento `file_added` e, se recusar, o arquivo guardado é apagado. O ULID da linha é
 *   o do arquivo guardado;
 * - **entrega** por route handler com `financeFilePolicy` (`GET /api/financeiro/arquivos/[ulid]`):
 *   sempre download, `nosniff`, `Cache-Control: private, no-store`; no portal só o
 *   `visible_to_client`; o link de cobrança (F4-6) confere o token antes;
 * - **remoção**: apaga a linha na transação (evento `file_removed`) e o arquivo depois do commit.
 */

const log = createLogger({ component: 'finance-files' });

const ENTRY_SHA_UNIQUE = 'finance_files_entry_id_sha256_unique';

function parseKind(
  raw: string | null,
  target: 'finance_entry' | 'finance_invoice',
): FinanceFileKind {
  const kind = raw ?? '';
  if (!FinanceFileKind.is(kind) || !financeFileKindAllowed(target, kind)) {
    throw ValidationError.field('tipo', FINANCE_CORE_MESSAGES.fileKindInvalid);
  }
  return kind;
}

async function paymentOfEntry(
  db: DbOrTx,
  entry: FinanceEntryRow,
  raw: string | null,
): Promise<{ id: number; ulid: string } | null> {
  if (raw === null || raw === '') {
    return null;
  }
  if (!isUlid(raw)) {
    throw ValidationError.field('pagamento', FINANCE_CORE_MESSAGES.filePaymentMismatch);
  }
  const [payment] = await db
    .select({ id: financePayments.id, ulid: financePayments.ulid })
    .from(financePayments)
    .where(and(eq(financePayments.ulid, raw), eq(financePayments.entryId, entry.id)))
    .limit(1);
  if (payment === undefined) {
    throw ValidationError.field('pagamento', FINANCE_CORE_MESSAGES.filePaymentMismatch);
  }
  return payment;
}

/** A nota recebe arquivo: existe (404), quem vê (403), emitida e com cliente (409), manage (403). */
function assertInvoiceTakesFiles(ctx: RequestContext, invoice: FinanceInvoiceRow): void {
  assertCan(ctx, financeInvoicePolicy, 'view', invoiceRecordOf(invoice));
  if (invoice.status !== FinanceInvoiceStatus.Issued) {
    throw new ConflictError(FINANCE_CORE_MESSAGES.fileInvoiceCanceled);
  }
  if (invoice.clientId === null) {
    throw new ConflictError(FINANCE_CORE_MESSAGES.entryAnonymized);
  }
  assertCan(ctx, financeInvoicePolicy, 'update', invoiceRecordOf(invoice));
}

function duplicateGuard<T>(work: () => Promise<T>): Promise<T> {
  return work().catch((error: unknown) => {
    if (isUniqueViolation(error, ENTRY_SHA_UNIQUE)) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.fileDuplicate);
    }
    throw error;
  });
}

export const financeEntryAttachmentTarget: AttachmentTarget = {
  name: 'finance_entry',
  maxBytes: FINANCE_FILE_LIMITS.maxBytes,
  kinds: ['pdf', 'jpeg', 'png', 'webp'],
  messages: {
    tooLarge: FINANCE_CORE_MESSAGES.fileTooLarge,
    badType: FINANCE_CORE_MESSAGES.badType,
  },
  rateLimit: RATE_LIMITS.financeUpload,
  async authorize(ctx, id, params) {
    const kind = parseKind(params.get('tipo'), 'finance_entry');
    const entry = await findEntryByUlid(id);
    assertManagesEntry(ctx, entry);
    assertCan(ctx, financeFilePolicy, 'create');
    await paymentOfEntry(getDb(), entry, params.get('pagamento'));
    const rules = financeUploadRules(kind);
    return {
      directory: financeFileDirectory({
        direction: entry.direction,
        clientId: entry.clientId,
        competence: entry.competence,
      }),
      clientId: entry.direction === 'receivable' ? entry.clientId : null,
      kinds: rules.kinds,
      maxBytes: rules.maxBytes,
      messages: rules.messages,
    };
  },
  async register(ctx, stored) {
    const kind = parseKind(stored.params.get('tipo'), 'finance_entry');
    const file = await registerEntryFile(ctx, stored.params.get('id') ?? '', kind, stored);
    return { fileUlid: file.ulid };
  },
};

async function registerEntryFile(
  ctx: RequestContext,
  entryUlid: string,
  kind: FinanceFileKind,
  stored: StoredAttachment,
): Promise<FinanceFileRow> {
  const actor = requireContextUser(ctx);
  const found = await findEntryByUlid(entryUlid);
  return duplicateGuard(() =>
    withTransaction(async (tx) => {
      const entry = await lockEntryById(tx, found.id);
      assertManagesEntry(ctx, entry);
      const payment = await paymentOfEntry(tx, entry, stored.params.get('pagamento'));
      const [same] = await tx
        .select({ id: financeFiles.id })
        .from(financeFiles)
        .where(and(eq(financeFiles.entryId, entry.id), eq(financeFiles.sha256, stored.sha256)))
        .limit(1);
      if (same !== undefined) {
        throw new ConflictError(FINANCE_CORE_MESSAGES.fileDuplicate);
      }
      const receivable = entry.direction === 'receivable';
      const [file] = await tx
        .insert(financeFiles)
        .values({
          ulid: stored.uploadUlid,
          entryId: entry.id,
          invoiceId: null,
          paymentId: payment?.id ?? null,
          clientId: receivable ? entry.clientId : null,
          kind,
          path: stored.relativePath,
          originalName: stored.originalName,
          mimeType: ATTACHMENT_FORMATS[stored.kind].mimeType,
          sizeBytes: stored.size,
          sha256: stored.sha256,
          visibleToClient: receivable && FinanceFileKind.visibleToClientByDefault(kind),
          uploadedBy: actor.id,
        })
        .returning();
      if (file === undefined) {
        throw new Error('Não foi possível gravar o arquivo.');
      }
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: entry.ulid,
        clientUlid: await clientUlidOf(tx, entry.clientId),
        event: FinanceEventType.FileAdded,
        actor: financeActor(ctx),
        after: {
          fileUlid: file.ulid,
          kind: file.kind,
          sizeBytes: Number(file.sizeBytes),
          paymentUlid: payment?.ulid ?? null,
          visibleToClient: file.visibleToClient,
        },
      });
      return file;
    }),
  );
}

export const financeInvoiceAttachmentTarget: AttachmentTarget = {
  name: 'finance_invoice',
  maxBytes: FINANCE_FILE_LIMITS.maxBytes,
  kinds: ['pdf', 'xml'],
  messages: {
    tooLarge: FINANCE_CORE_MESSAGES.fileTooLarge,
    badType: FINANCE_CORE_MESSAGES.badType,
  },
  rateLimit: RATE_LIMITS.financeUpload,
  async authorize(ctx, id, params) {
    const kind = parseKind(params.get('tipo'), 'finance_invoice');
    const invoice = await findInvoiceByUlid(id);
    assertInvoiceTakesFiles(ctx, invoice);
    assertCan(ctx, financeFilePolicy, 'create');
    const rules = financeUploadRules(kind);
    return {
      directory: financeFileDirectory({
        direction: 'invoice',
        clientId: invoice.clientId,
        competence: null,
      }),
      clientId: invoice.clientId,
      kinds: rules.kinds,
      maxBytes: rules.maxBytes,
      messages: rules.messages,
    };
  },
  async register(ctx, stored) {
    const kind = parseKind(stored.params.get('tipo'), 'finance_invoice');
    const file = await registerInvoiceFile(ctx, stored.params.get('id') ?? '', kind, stored);
    return { fileUlid: file.ulid };
  },
};

async function registerInvoiceFile(
  ctx: RequestContext,
  invoiceUlid: string,
  kind: FinanceFileKind,
  stored: StoredAttachment,
): Promise<FinanceFileRow> {
  const actor = requireContextUser(ctx);
  return withTransaction(async (tx) => {
    const invoice = await findInvoiceByUlid(invoiceUlid, tx, { forUpdate: true });
    assertInvoiceTakesFiles(ctx, invoice);
    const [same] = await tx
      .select({ id: financeFiles.id })
      .from(financeFiles)
      .where(and(eq(financeFiles.invoiceId, invoice.id), eq(financeFiles.sha256, stored.sha256)))
      .limit(1);
    if (same !== undefined) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.fileDuplicate);
    }
    const [file] = await tx
      .insert(financeFiles)
      .values({
        ulid: stored.uploadUlid,
        entryId: null,
        invoiceId: invoice.id,
        clientId: invoice.clientId,
        kind,
        path: stored.relativePath,
        originalName: stored.originalName,
        mimeType: ATTACHMENT_FORMATS[stored.kind].mimeType,
        sizeBytes: stored.size,
        sha256: stored.sha256,
        visibleToClient: FinanceFileKind.visibleToClientByDefault(kind),
        uploadedBy: actor.id,
      })
      .returning();
    if (file === undefined) {
      throw new Error('Não foi possível gravar o arquivo.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Invoice,
      entityUlid: invoice.ulid,
      clientUlid: await clientUlidOf(tx, invoice.clientId),
      event: FinanceEventType.FileAdded,
      actor: financeActor(ctx),
      after: {
        fileUlid: file.ulid,
        kind: file.kind,
        sizeBytes: Number(file.sizeBytes),
        visibleToClient: file.visibleToClient,
      },
    });
    return file;
  });
}

export interface FinanceFileDelivery {
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  filename: string;
}

/**
 * O arquivo para a entrega (`GET /api/financeiro/arquivos/[ulid]`; o portal, F4-12, usa a mesma
 * função): arquivo por ULID sem escopo (404), `financeFilePolicy.view` (403; no portal só o
 * visível ao cliente) e o arquivo no disco (sumido → 404).
 */
export async function deliverFinanceFile(
  ctx: RequestContext,
  fileUlid: string,
): Promise<FinanceFileDelivery> {
  const { file, entry, invoice } = await findFileByUlid(fileUlid);
  assertCan(ctx, financeFilePolicy, 'view', fileRecordOf(file, entry, invoice));
  const info = await getStorage().stat(file.path);
  if (info === null) {
    log.warn({ file: file.ulid }, 'Arquivo do financeiro sem o arquivo no disco');
    throw new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  }
  return {
    relativePath: file.path,
    info,
    contentType: file.mimeType,
    filename: file.originalName,
  };
}

/** Trava o dono do arquivo (título ou nota) na ordem global e confere de novo quem mexe. */
async function lockOwnerForChange(
  ctx: RequestContext,
  tx: DbOrTx,
  file: FinanceFileRow,
): Promise<{
  entry: FinanceEntryRow | null;
  invoice: FinanceInvoiceRow | null;
  clientUlid: string | null;
}> {
  if (file.entryId !== null) {
    const entry = await lockEntryById(tx, file.entryId);
    assertManagesEntry(ctx, entry);
    return { entry, invoice: null, clientUlid: await clientUlidOf(tx, entry.clientId) };
  }
  const [invoice] = await tx
    .select()
    .from(financeInvoices)
    .where(eq(financeInvoices.id, file.invoiceId ?? 0))
    .for('update')
    .limit(1);
  if (invoice === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  }
  assertCan(ctx, financeFilePolicy, 'delete', fileRecordOf(file, null, invoice));
  return { entry: null, invoice, clientUlid: await clientUlidOf(tx, invoice.clientId) };
}

/** **Remover arquivo**: a linha sai na transação; o arquivo, depois do commit. */
export async function removeFinanceFile(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string }> {
  const data = parseInput(financeFileRemoveSchema, input);
  const { file, entry, invoice } = await findFileByUlid(data.fileUlid);
  const record = fileRecordOf(file, entry, invoice);
  assertCan(ctx, financeFilePolicy, 'view', record);
  if (entry !== null) {
    assertManagesEntry(ctx, entry);
  }
  assertCan(ctx, financeFilePolicy, 'delete', record);
  const path = await withTransaction(async (tx) => {
    const owner = await lockOwnerForChange(ctx, tx, file);
    const [removed] = await tx
      .delete(financeFiles)
      .where(eq(financeFiles.id, file.id))
      .returning({ path: financeFiles.path });
    if (removed === undefined) {
      return null;
    }
    await recordFinanceEvent(tx, {
      entity: owner.entry !== null ? FinanceEventEntity.Entry : FinanceEventEntity.Invoice,
      entityUlid: owner.entry?.ulid ?? owner.invoice?.ulid ?? null,
      clientUlid: owner.clientUlid,
      event: FinanceEventType.FileRemoved,
      actor: financeActor(ctx),
      before: { fileUlid: file.ulid, kind: file.kind, sizeBytes: Number(file.sizeBytes) },
    });
    return removed.path;
  });
  if (path !== null) {
    await getStorage().delete(path);
  }
  return { message: FINANCE_CORE_MESSAGES.fileRemoved };
}

/** "Mostrar ao cliente": só no a receber e na nota (o arquivo do a pagar é da agência). */
export async function setFinanceFileVisibility(
  ctx: RequestContext,
  input: unknown,
): Promise<{ file: FinanceFileRow; message: string }> {
  const data = parseInput(financeFileVisibilitySchema, input);
  const { file, entry, invoice } = await findFileByUlid(data.fileUlid);
  const record = fileRecordOf(file, entry, invoice);
  assertCan(ctx, financeFilePolicy, 'view', record);
  if (entry !== null) {
    assertManagesEntry(ctx, entry);
  }
  assertCan(ctx, financeFilePolicy, 'update', record);
  if (data.visibleToClient && entry !== null && entry.direction === 'payable') {
    throw ValidationError.field('visibleToClient', FINANCE_CORE_MESSAGES.filePayableNotVisible);
  }
  const updated = await withTransaction(async (tx) => {
    const owner = await lockOwnerForChange(ctx, tx, file);
    const [after] = await tx
      .update(financeFiles)
      .set({ visibleToClient: data.visibleToClient })
      .where(eq(financeFiles.id, file.id))
      .returning();
    if (after === undefined) {
      throw new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
    }
    if (after.visibleToClient !== file.visibleToClient) {
      await recordFinanceEvent(tx, {
        entity: owner.entry !== null ? FinanceEventEntity.Entry : FinanceEventEntity.Invoice,
        entityUlid: owner.entry?.ulid ?? owner.invoice?.ulid ?? null,
        clientUlid: owner.clientUlid,
        event: FinanceEventType.Updated,
        actor: financeActor(ctx),
        before: { fileUlid: file.ulid, visibleToClient: file.visibleToClient },
        after: { fileUlid: file.ulid, visibleToClient: after.visibleToClient },
      });
    }
    return after;
  });
  return {
    file: updated,
    message: FINANCE_CORE_MESSAGES.fileVisibilitySaved(updated.visibleToClient),
  };
}

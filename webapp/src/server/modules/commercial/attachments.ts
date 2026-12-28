import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { commercialLeads } from '@/server/db/schema';
import {
  ATTACHMENT_FORMATS,
  type AttachmentTarget,
  attachmentKindOfPath,
} from '@/server/lib/attachment-formats';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { QuoteStatus } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { documentNumberOf } from './numbering';
import {
  COMMERCIAL_NOT_FOUND,
  findQuoteAcceptanceByUlid,
  findQuoteById,
  findQuoteByUlid,
  quoteRecordOf,
} from './records';

/**
 * Alvo `quote_acceptance` do envio de anexos (ESPEC-FASES-2-4, A.12; passo C3): o print ou o PDF da
 * conversa em que o cliente aceitou, para o aceite informado pela agência (G.2.2, item 9; C-D12).
 *
 * - Autoriza **antes de ler o corpo**: orçamento por ULID (sem escopo; 404 se não existe), policy
 *   `registerReportedAcceptance` (owner e admin; 403 pela policy) e o orçamento enviado, aguardando
 *   resposta (409 se não).
 * - Tipos: PDF, JPEG, PNG e WebP; teto de 10 MB.
 * - Destino: `clients/<id>/comercial/anexos/` (orçamento de cliente) ou
 *   `agencia/contatos/<leadUlid>/anexos/` (de contato ainda não convertido; sai com "Excluir
 *   contato"). O arquivo fica com o nome `<uploadUlid>.<ext>` e o caso de uso do aceite informado
 *   (C5) o acha por `findAttachmentUpload` com o mesmo destino.
 */

export const QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

export const QUOTE_ACCEPTANCE_NOT_WAITING =
  'Só dá para anexar o aceite de um orçamento enviado que ainda espera resposta. Atualize a página para ver a situação atual.';

/** Pasta dos anexos do orçamento (cliente ou contato). */
export async function quoteAttachmentDirectory(quote: {
  clientId: number | null;
  leadId: number | null;
}): Promise<string> {
  if (quote.clientId !== null) {
    return `clients/${quote.clientId}/comercial/anexos`;
  }
  if (quote.leadId === null) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  const [lead] = await getDb()
    .select({ ulid: commercialLeads.ulid })
    .from(commercialLeads)
    .where(eq(commercialLeads.id, quote.leadId))
    .limit(1);
  if (lead === undefined) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.quote);
  }
  return `agencia/contatos/${lead.ulid}/anexos`;
}

export const quoteAcceptanceAttachmentTarget: AttachmentTarget = {
  name: 'quote_acceptance',
  maxBytes: QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES,
  kinds: ['pdf', 'jpeg', 'png', 'webp'],
  messages: {
    tooLarge: COMMERCIAL_MESSAGES.reported.attachmentTooLarge,
    badType: COMMERCIAL_MESSAGES.reported.attachmentType,
  },
  async authorize(ctx, id) {
    const quote = await findQuoteByUlid(id);
    assertCan(ctx, quotePolicy, 'registerReportedAcceptance', quoteRecordOf(quote));
    if (quote.status !== QuoteStatus.Sent) {
      throw new ConflictError(QUOTE_ACCEPTANCE_NOT_WAITING);
    }
    return {
      directory: await quoteAttachmentDirectory(quote),
      clientId: quote.clientId,
    };
  },
};

export interface AcceptanceAttachmentFile {
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  filename: string;
}

/**
 * O anexo do aceite informado, para `GET /api/comercial/aceites/[ulid]/anexo` (A.12): aceite por
 * ULID sem escopo (404), orçamento dele e a policy `viewTrail` (só a agência que alcança o
 * orçamento; o portal não vê a evidência técnica; 403). Sem anexo ou arquivo sumido → 404.
 */
export async function resolveAcceptanceAttachment(
  ctx: RequestContext,
  acceptanceUlid: string,
): Promise<AcceptanceAttachmentFile> {
  const acceptance = await findQuoteAcceptanceByUlid(acceptanceUlid);
  const quote = await findQuoteById(acceptance.quoteId);
  assertCan(ctx, quotePolicy, 'viewTrail', quoteRecordOf(quote));
  const relativePath = acceptance.reportedEvidencePath;
  const kind = relativePath === null ? null : attachmentKindOfPath(relativePath);
  if (relativePath === null || kind === null) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.acceptance);
  }
  const info = await getStorage().stat(relativePath);
  if (info === null) {
    throw new NotFoundError(COMMERCIAL_NOT_FOUND.acceptance);
  }
  const number = documentNumberOf('quote', quote);
  const base = number === null ? `aceite-${acceptance.ulid}` : `aceite-${number.replace('/', '-')}`;
  return {
    relativePath,
    info,
    contentType: ATTACHMENT_FORMATS[kind].mimeType,
    filename: `${base}.${ATTACHMENT_FORMATS[kind].extension}`,
  };
}

import 'server-only';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { quotePolicy } from '@/server/authz/policies/quote';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { findAttachmentUpload } from '@/server/lib/attachments';
import { toUtc } from '@/server/lib/dates';
import { ConflictError, GoneError, ValidationError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { parseInput } from '@/server/lib/validation';
import { AcceptanceChannel, QuoteStatus, QuoteVersionStatus } from '@/shared/enums';
import { AGENCY_TIMEZONE } from '@/shared/rules/agency-time';
import { brDocumentKindOf } from '@/shared/rules/br-document';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import { reportedAcceptanceSchema } from '@/shared/schemas/commercial';
import { type AppliedAcceptance, applyAcceptance, queueAcceptanceNotices } from '../acceptance';
import { quoteAcceptanceAttachmentTarget, quoteAttachmentDirectory } from '../attachments';
import { userActor } from '../events';
import { loadQuoteParty } from '../quote-data';
import {
  findQuoteByUlid,
  findQuoteVersionByUlid,
  lockQuote,
  lockQuoteVersion,
  quoteRecordOf,
} from '../records';

/**
 * "Registrar aceite informado" (ESPEC-FASES-2-4, G.2.2 item 9, G.5.3 e C-D12; passo C5): só owner e
 * admin (`registerReportedAcceptance`), com o anexo obrigatório (print ou PDF enviado antes por
 * `/api/anexos/enviar`, achado pelo ULID na pasta do orçamento, com o SHA-256 conferido) e a data
 * informada no horário de Recife, convertida para UTC: nunca no futuro, nunca antes do envio da
 * versão e nunca depois do vencimento dela ("na data informada este orçamento já tinha vencido").
 * O núcleo é o mesmo do aceite pelo link (`applyAcceptance`, canal `agency_reported`): o
 * comprovante sai com o selo de prova mais fraca e não houve confirmação por código.
 */

export interface RegisteredReportedAcceptance {
  acceptanceUlid: string;
  message: string;
  /** Aviso de G.2.2 item 8 quando o aceite descartou o rascunho de revisão. */
  notice: string | null;
}

export async function registerReportedAcceptance(
  ctx: RequestContext,
  input: unknown,
): Promise<RegisteredReportedAcceptance> {
  const actor = requireContextUser(ctx);
  const data = parseInput(reportedAcceptanceSchema, input);
  const found = await findQuoteByUlid(data.quoteUlid);
  assertCan(ctx, quotePolicy, 'view', quoteRecordOf(found));
  assertCan(ctx, quotePolicy, 'registerReportedAcceptance', quoteRecordOf(found));
  const foundVersion = await findQuoteVersionByUlid(data.versionUlid);
  if (foundVersion.quoteId !== found.id) {
    throw new ConflictError(QUOTE_FLOW_MESSAGES.versionNotFound);
  }
  const acceptedAt = toUtc(data.acceptedAtLocal, AGENCY_TIMEZONE);
  // O arquivo é lido fora da transação (hash do disco): só o caminho e o hash entram nela.
  const evidence = await findAttachmentUpload(
    quoteAcceptanceAttachmentTarget,
    await quoteAttachmentDirectory(found),
    data.evidenceUploadUlid,
  );
  if (evidence === null) {
    throw ValidationError.field(
      'evidenceUploadUlid',
      COMMERCIAL_MESSAGES.reported.attachmentRequired,
    );
  }

  const applied: AppliedAcceptance = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.id);
    const version = await lockQuoteVersion(tx, foundVersion.id);
    if (quote.status === QuoteStatus.Accepted) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.alreadyAccepted);
    }
    assertCan(ctx, quotePolicy, 'registerReportedAcceptance', quoteRecordOf(quote));
    if (
      quote.status !== QuoteStatus.Sent ||
      version.status !== QuoteVersionStatus.Sent ||
      version.expiresAt === null ||
      version.frozenAt === null
    ) {
      throw new ConflictError(COMMERCIAL_MESSAGES.quote.linkVersionNotSent);
    }
    const party = await loadQuoteParty(tx, quote);
    if (party.client?.archived === true) {
      throw new GoneError(COMMERCIAL_MESSAGES.quote.clientArchived);
    }
    const now = await dbClock(tx);
    if (acceptedAt.getTime() > now.getTime()) {
      throw ValidationError.field('acceptedAtLocal', COMMERCIAL_MESSAGES.reported.futureDate);
    }
    if (acceptedAt.getTime() < version.frozenAt.getTime()) {
      throw ValidationError.field('acceptedAtLocal', QUOTE_FLOW_MESSAGES.reportedBeforeSend);
    }
    if (acceptedAt.getTime() > version.expiresAt.getTime()) {
      throw new ConflictError(COMMERCIAL_MESSAGES.reported.expiredAtDate);
    }
    return applyAcceptance(tx, {
      quote,
      version,
      party,
      channel: AcceptanceChannel.AgencyReported,
      signer: {
        name: data.signerName,
        document: data.signerDocument,
        documentKind: brDocumentKindOf(data.signerDocument),
        role: data.signerRole,
        represents: null,
        email: null,
        emailVerifiedAt: null,
      },
      ip: null,
      userAgent: null,
      acceptedAt,
      consentTexts: { reported: COMMERCIAL_MESSAGES.reported.weakerProof },
      reported: {
        reportedBy: actor.id,
        channel: data.channel,
        note: data.note,
        evidencePath: evidence.relativePath,
        evidenceSha256: evidence.sha256,
      },
      actor: userActor(ctx),
      causer: ctx,
    });
  });
  await queueAcceptanceNotices(applied);
  return {
    acceptanceUlid: applied.acceptance.ulid,
    message: QUOTE_FLOW_MESSAGES.reportedRegistered(data.signerName, applied.number),
    notice:
      applied.discardedDraftVersion === null
        ? null
        : COMMERCIAL_MESSAGES.quote.revisionDiscarded(
            data.signerName,
            applied.version.version,
            applied.discardedDraftVersion,
          ),
  };
}

import 'server-only';
import { eq, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { auditWebappChange } from '@/server/audit/webapp';
import type { RequestContext } from '@/server/authz/context';
import { imageConsentPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { imageConsents, MorphType } from '@/server/db/schema';
import {
  ATTACHMENT_FORMATS,
  type AttachmentTarget,
  attachmentKindOfPath,
} from '@/server/lib/attachment-formats';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import {
  CONSENT_ATTACHMENT_TARGET,
  CONSENT_LIMITS,
  CONSENT_MESSAGES,
  consentDownloadName,
  consentFileDirectory,
} from '@/shared/rules/consents';
import {
  clientBasicsOf,
  consentAuditRow,
  findConsentByUlid,
  type ImageConsentRow,
  lockConsentById,
} from './records';

/**
 * Arquivo do termo assinado (ESPEC-FASE-5, CFM-D11, CFM-D12 e C.5; trilha C1): entra pela porta
 * única de anexos (`POST /api/anexos/enviar?alvo=image_consent&id=<ulid do termo>`).
 *
 * - **Autoriza antes de ler o corpo** (`authorize`): o termo por ULID (404), `consents.manage` no
 *   cliente e da agência (403), cliente arquivado (404), termo revogado (409) e termo em uso que já
 *   tem arquivo (409, CFM-D12: termo em uso não muda; revoga-se e cadastra-se outro).
 * - PDF, JPEG, PNG ou WebP até 10 MB, **tipo pelos bytes** (a porta de anexos), nunca pelo nome.
 * - **Nome original descartado** (revisão adversarial): o termo costuma ter o nome do paciente no
 *   nome do arquivo; não vai para o banco, para o log nem para o nome guardado. O arquivo fica em
 *   `clients/<id>/autorizacoes/<ulid do termo>/<ulid do envio>.<ext>` (sai com o cliente, fora da
 *   guarda configurável, CFM-D19).
 * - `register` grava caminho, tipo, tamanho e SHA-256 no termo, na transação com o termo travado,
 *   confere de novo revogado e em uso, e apaga o arquivo anterior **depois** do commit.
 * - Entrega por route handler (`GET /api/autorizacoes/[ulid]/arquivo`): sempre download, nome
 *   `autorizacao-<ulid>.<ext>`, `no-store`, `nosniff`, auditoria `file_downloaded`.
 */

const log = createLogger({ component: 'consent-files' });

/** O termo está ligado a uma mídia que está em algum post (não excluído)? (CFM-D12) */
export async function consentInUse(db: DbOrTx, consentId: number): Promise<boolean> {
  const result = await db.execute<{ used: boolean }>(sql`
    select exists (
      select 1
        from image_consent_media icm
        join post_media pm on pm.media_asset_id = icm.media_asset_id
        join posts p on p.id = pm.post_id and p.deleted_at is null
       where icm.image_consent_id = ${consentId}
    ) as used
  `);
  return result.rows[0]?.used === true;
}

/** O termo recebe arquivo agora? Revogado → 409; em uso já com arquivo → 409. */
async function assertTakesFile(db: DbOrTx, consent: ImageConsentRow): Promise<void> {
  if (consent.revokedAt !== null) {
    throw new ConflictError(CONSENT_MESSAGES.fileRevoked, { code: 'consent_revoked' });
  }
  if (consent.filePath !== null && (await consentInUse(db, consent.id))) {
    throw new ConflictError(CONSENT_MESSAGES.fileInUse, { code: 'consent_in_use' });
  }
}

async function activeClientOf(db: DbOrTx, consent: ImageConsentRow) {
  const client = await clientBasicsOf(db, consent.clientId);
  if (client === null || client.archived) {
    throw new NotFoundError(CONSENT_MESSAGES.clientArchived);
  }
  return client;
}

export const imageConsentAttachmentTarget: AttachmentTarget = {
  name: CONSENT_ATTACHMENT_TARGET,
  maxBytes: CONSENT_LIMITS.fileMaxBytes,
  kinds: ['pdf', 'jpeg', 'png', 'webp'],
  messages: { tooLarge: CONSENT_MESSAGES.fileBadType, badType: CONSENT_MESSAGES.fileBadType },
  async authorize(ctx, id) {
    const consent = await findConsentByUlid(id);
    assertCan(ctx, imageConsentPolicy, 'update', consent);
    await activeClientOf(getDb(), consent);
    await assertTakesFile(getDb(), consent);
    return {
      directory: consentFileDirectory(consent.clientId, consent.ulid),
      clientId: consent.clientId,
    };
  },
  async register(ctx, stored) {
    const found = await findConsentByUlid(stored.params.get('id') ?? '');
    let previous: string | null = null;
    const saved = await withTransaction(async (tx) => {
      const before = await lockConsentById(tx, found.id);
      assertCan(ctx, imageConsentPolicy, 'update', before);
      await activeClientOf(tx, before);
      await assertTakesFile(tx, before);
      previous = before.filePath;
      const [after] = await tx
        .update(imageConsents)
        .set({
          filePath: stored.relativePath,
          fileMime: ATTACHMENT_FORMATS[stored.kind].mimeType,
          fileSize: stored.size,
          fileSha256: stored.sha256,
          updatedAt: new Date(),
        })
        .where(eq(imageConsents.id, before.id))
        .returning();
      if (after === undefined) {
        throw new NotFoundError(CONSENT_MESSAGES.notFound);
      }
      await auditWebappChange(tx, {
        model: 'ImageConsent',
        event: 'updated',
        subjectId: after.id,
        clientId: after.clientId,
        before: consentAuditRow(before),
        after: consentAuditRow(after),
        causer: ctx,
      });
      return after;
    });
    if (previous !== null && previous !== saved.filePath) {
      // O arquivo anterior sai depois do commit (desfeita a transação, o novo é que sai).
      await getStorage()
        .delete(previous)
        .catch((error: unknown) => {
          log.warn(
            { consent_ulid: saved.ulid, code: (error as NodeJS.ErrnoException).code },
            'Termo de imagem: o arquivo anterior não pôde ser apagado do disco',
          );
        });
    }
    return {
      consentUlid: saved.ulid,
      replaced: previous !== null,
      message: previous !== null ? CONSENT_MESSAGES.fileReplaced : CONSENT_MESSAGES.fileReceived,
    };
  },
};

export interface ConsentFileDelivery {
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  filename: string;
}

/**
 * O arquivo do termo para o download (C.5): só a agência (403 para o usuário do cliente, antes de
 * olhar o termo), termo por ULID sem escopo (404), `viewFile` (403), cliente arquivado ou excluído
 * (404), arquivo ausente no registro ou no disco (404). Cada download gera `file_downloaded`.
 */
export async function deliverConsentFile(
  ctx: RequestContext,
  consentUlid: string,
): Promise<ConsentFileDelivery> {
  if (ctx.user?.type !== 'agency') {
    throw new ForbiddenError();
  }
  const consent = await findConsentByUlid(consentUlid);
  assertCan(ctx, imageConsentPolicy, 'viewFile', consent);
  const client = await clientBasicsOf(getDb(), consent.clientId);
  if (client === null || client.archived) {
    throw new NotFoundError(CONSENT_MESSAGES.clientArchived);
  }
  if (consent.filePath === null || consent.fileMime === null) {
    throw new NotFoundError(CONSENT_MESSAGES.fileMissing);
  }
  const info = await getStorage().stat(consent.filePath);
  if (info === null) {
    log.warn({ consent_ulid: consent.ulid }, 'Termo de imagem sem o arquivo no disco');
    throw new NotFoundError(CONSENT_MESSAGES.fileMissing);
  }
  const kind = attachmentKindOfPath(consent.filePath);
  const extension = kind === null ? 'bin' : ATTACHMENT_FORMATS[kind].extension;
  await recordActivity({
    logName: 'ImageConsent',
    description: 'file_downloaded',
    event: 'file_downloaded',
    subject: { type: MorphType.ImageConsent, id: consent.id },
    causerId: ctx.user?.id ?? null,
    properties: { client_id: consent.clientId },
  });
  return {
    relativePath: consent.filePath,
    info,
    contentType: consent.fileMime,
    filename: consentDownloadName(consent.ulid, extension),
  };
}

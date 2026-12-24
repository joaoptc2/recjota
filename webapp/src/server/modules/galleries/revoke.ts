import 'server-only';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import { galleries, galleryReviewers } from '@/server/db/schema';
import { GalleryEventKind } from '@/shared/enums';
import { recordGalleryActivity, recordGalleryEvent } from './activity';

/**
 * Desativa os links de galeria ainda ativos enviados a um e-mail (comparado sem diferenciar
 * maiúsculas) nos clientes dados (`'all'`: em todos), na transação de quem tirou o acesso
 * (G8, ESPEC A.4): "Remover acesso", "Mudar papel" de aprovador e a desativação. Só as pessoas
 * com link (`user_id` nulo, `token_hash` presente, `link_revoked_at` nulo): quem entra pelo portal
 * perde a galeria com a sessão e o vínculo. Igual ao "Desativar link" manual (`link_revoked_at`,
 * a sessão cai na próxima página), com `link_revoked_by` nulo (foi o sistema), o evento
 * `link_revoked` na trilha da galeria com `{ reason: 'access_removed' }` e a linha de auditoria
 * (`link_revoked` com o ULID da pessoa, que a guarda de restauração lê).
 *
 * Trava só as linhas das pessoas (em ordem de id): a ação da galeria que chegar depois (galeria →
 * pessoa) espera esta transação e encontra o link desativado. Devolve quantos links desativou.
 */
export async function revokeGalleryLinksOfEmail(
  db: DbOrTx,
  input: { email: string; clientIds: readonly number[] | 'all'; now: Date },
): Promise<number> {
  if (input.clientIds !== 'all' && input.clientIds.length === 0) {
    return 0;
  }
  const email = input.email.trim();
  if (email === '') {
    return 0;
  }
  const targets = await db
    .select({
      id: galleryReviewers.id,
      ulid: galleryReviewers.ulid,
      galleryId: galleries.id,
      galleryUlid: galleries.ulid,
      clientId: galleries.clientId,
    })
    .from(galleryReviewers)
    .innerJoin(galleries, eq(galleries.id, galleryReviewers.galleryId))
    .where(
      and(
        input.clientIds === 'all'
          ? undefined
          : inArray(galleryReviewers.clientId, [...input.clientIds]),
        isNull(galleryReviewers.userId),
        isNotNull(galleryReviewers.tokenHash),
        isNull(galleryReviewers.linkRevokedAt),
        sql`lower(${galleryReviewers.email}) = lower(${email})`,
      ),
    )
    .orderBy(asc(galleryReviewers.id))
    .for('update', { of: galleryReviewers });
  if (targets.length === 0) {
    return 0;
  }
  const revoked = await db
    .update(galleryReviewers)
    .set({ linkRevokedAt: input.now, linkRevokedBy: null, updatedAt: input.now })
    .where(
      and(
        inArray(
          galleryReviewers.id,
          targets.map((target) => target.id),
        ),
        isNull(galleryReviewers.linkRevokedAt),
      ),
    )
    .returning({ id: galleryReviewers.id });
  const done = new Set(revoked.map((row) => row.id));
  const ctx = systemContext();
  for (const target of targets) {
    if (!done.has(target.id)) {
      continue;
    }
    const gallery = { id: target.galleryId, ulid: target.galleryUlid, clientId: target.clientId };
    await recordGalleryEvent(db, {
      gallery,
      kind: GalleryEventKind.LinkRevoked,
      reviewerId: target.id,
      details: { reason: 'access_removed' },
    });
    await recordGalleryActivity(db, {
      ctx,
      gallery,
      description: 'link_revoked',
      properties: { reviewer_ulid: target.ulid, reason: 'access_removed' },
    });
  }
  return done.size;
}

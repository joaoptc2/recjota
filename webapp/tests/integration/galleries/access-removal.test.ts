import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import { activityLog, clientUser, galleryEvents, galleryReviewers } from '@/server/db/schema';
import { revokePublicLinksOfEmail } from '@/server/modules/public-links/revoke';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { GalleryEventKind, RoleName } from '@/shared/enums';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createGallery,
  createGalleryReviewer,
  createUser,
} from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';

/**
 * Quem perde o acesso perde também o link pessoal das galerias (ESPEC-FASES-2-4, G8; a mesma regra
 * dos links de aprovação, B-01): "Remover acesso" desativa os links das galerias daquele cliente
 * para o e-mail da pessoa, "Mudar papel" de aprovador para outro papel os de todos os clientes
 * vinculados, e desativar os de todos os clientes. E-mail sem diferenciar maiúsculas; a pessoa do
 * portal (sem link) e o link já desativado ficam como estão; a trilha diz o motivo.
 */

const T1 = new Date('2026-12-10T15:00:00.000Z');

async function reviewerRow(id: number) {
  const [row] = await getDb().select().from(galleryReviewers).where(eq(galleryReviewers.id, id));
  if (row === undefined) throw new Error('pessoa da galeria sumiu');
  return row;
}

/** Acme (cenário de aprovação) e Bonsai, em que o aprovador da Acme também aprova. */
async function scenario() {
  const s = await approvalScenario();
  const approver = s.approver;
  if (approver === undefined) throw new Error('cenário sem aprovador');
  const owner = await createUser({ role: RoleName.Owner });
  const ownerCtx = await contextFor(owner);
  const bonsai = await createClient({ name: 'Bonsai' });
  await getDb()
    .insert(clientUser)
    .values({ clientId: bonsai.id, userId: approver.id, role: RoleName.ClientAdmin });
  const acmeGallery = await createGallery({ clientId: s.client.id, state: 'published' });
  const bonsaiGallery = await createGallery({ clientId: bonsai.id, state: 'published' });
  // O link da Acme foi gravado com o e-mail em maiúsculas.
  const acmeLink = await createGalleryReviewer({
    gallery: acmeGallery,
    email: approver.email.toUpperCase(),
  });
  const bonsaiLink = await createGalleryReviewer({ gallery: bonsaiGallery, email: approver.email });
  // A colega com link na mesma galeria e a mesma pessoa entrando pelo portal (sem link).
  const colleague = await createGalleryReviewer({
    gallery: acmeGallery,
    email: 'colega@acme.test',
  });
  const portal = await createGalleryReviewer({ gallery: acmeGallery, userId: approver.id });
  return {
    ...s,
    approver,
    owner,
    ownerCtx,
    bonsai,
    acmeGallery,
    acmeLink: acmeLink.reviewer,
    bonsaiLink: bonsaiLink.reviewer,
    colleague: colleague.reviewer,
    portal: portal.reviewer,
  };
}

describe('links de galeria de quem perde o acesso', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('"Remover acesso" desativa os links das galerias deste cliente (sem diferenciar maiúsculas), com o motivo na trilha; o de outro cliente, o da colega e a pessoa do portal ficam', async () => {
    const s = await scenario();

    const result = await unlinkUserFromClient(s.ownerCtx, s.client.ulid, s.approver.ulid, T1);
    expect(result).toEqual({
      message:
        'Marcos da Acme não tem mais acesso a Acme Café. Os links de galeria enviados a essa pessoa para este cliente deixaram de valer.',
      revokedLinks: 1,
    });
    expect(await reviewerRow(s.acmeLink.id)).toMatchObject({
      linkRevokedAt: T1,
      linkRevokedBy: null,
    });
    expect((await reviewerRow(s.bonsaiLink.id)).linkRevokedAt).toBeNull();
    expect((await reviewerRow(s.colleague.id)).linkRevokedAt).toBeNull();
    expect((await reviewerRow(s.portal.id)).linkRevokedAt).toBeNull();

    const [event] = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.reviewerId, s.acmeLink.id),
          eq(galleryEvents.kind, GalleryEventKind.LinkRevoked),
        ),
      );
    expect(event?.details).toEqual({ reason: 'access_removed' });
    const activity = await getDb()
      .select({ properties: activityLog.properties })
      .from(activityLog)
      .where(
        and(
          eq(activityLog.logName, 'Gallery'),
          eq(activityLog.description, 'link_revoked'),
          sql`${activityLog.properties} ->> 'reviewer_ulid' = ${s.acmeLink.ulid}`,
        ),
      );
    expect(activity).toHaveLength(1);
    expect(activity[0]?.properties).toMatchObject({
      reason: 'access_removed',
      gallery_ulid: s.acmeGallery.ulid,
    });
  });

  it('"Mudar papel" de aprovador para visualizador desativa os links de galeria em todos os clientes vinculados; voltar a aprovador não reativa', async () => {
    const s = await scenario();

    const result = await changeUserRole(
      s.ownerCtx,
      s.approver.ulid,
      { role: RoleName.ClientViewer },
      T1,
    );
    expect(result).toEqual({
      message:
        'Marcos da Acme agora é Visualizador do cliente. Os links de galeria enviados a essa pessoa deixaram de valer.',
      changed: true,
      reviewHref: null,
    });
    expect((await reviewerRow(s.acmeLink.id)).linkRevokedAt).toEqual(T1);
    expect((await reviewerRow(s.bonsaiLink.id)).linkRevokedAt).toEqual(T1);
    expect((await reviewerRow(s.colleague.id)).linkRevokedAt).toBeNull();

    const back = await changeUserRole(
      s.ownerCtx,
      s.approver.ulid,
      { role: RoleName.ClientAdmin },
      T1,
    );
    expect(back.message).toBe('Marcos da Acme agora é Aprovador do cliente.');
    expect((await reviewerRow(s.acmeLink.id)).linkRevokedAt).toEqual(T1);
  });

  it('desativar alguém da equipe desativa os links de galeria e de aprovação do e-mail em todos os clientes, e o texto cita os dois; o já desativado fica com a data dele', async () => {
    const s = await approvalScenario();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const other = await createClient({ name: 'Outro' });
    const gallery = await createGallery({ clientId: s.client.id, state: 'published' });
    const otherGallery = await createGallery({ clientId: other.id, state: 'published' });
    const first = await createGalleryReviewer({ gallery, email: s.gestor.email.toUpperCase() });
    const second = await createGalleryReviewer({ gallery: otherGallery, email: s.gestor.email });
    const earlier = new Date('2026-12-01T10:00:00.000Z');
    const old = await createGalleryReviewer({
      gallery: otherGallery,
      email: s.gestor.email,
      linkRevokedAt: earlier,
    });
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    await createApprovalLink({
      post,
      recipientEmail: s.gestor.email,
      expiresAt: new Date(T1.getTime() + 48 * 3_600_000),
    });

    const result = await toggleUserActive(ctx, s.gestor.ulid, { active: false }, T1);
    expect(result.message).toBe(
      'Gabriel Gestor desativado(a). Ele(a) não consegue mais entrar e os links de aprovação e de galeria enviados a ele(a) deixaram de valer; nada foi apagado.',
    );
    expect((await reviewerRow(first.reviewer.id)).linkRevokedAt).toEqual(T1);
    expect((await reviewerRow(second.reviewer.id)).linkRevokedAt).toEqual(T1);
    expect((await reviewerRow(old.reviewer.id)).linkRevokedAt).toEqual(earlier);

    // Só com link de galeria, o texto cita só a galeria.
    const only = await createUser({ name: 'Paula Gestora', role: RoleName.Gestor });
    await createGalleryReviewer({ gallery, email: only.email });
    expect((await toggleUserActive(ctx, only.ulid, { active: false }, T1)).message).toBe(
      'Paula Gestora desativado(a). Ele(a) não consegue mais entrar e os links de galeria enviados a ele(a) deixaram de valer; nada foi apagado.',
    );
  });

  it('revokePublicLinksOfEmail conta os dois tipos de link, só nos clientes pedidos', async () => {
    const s = await scenario();
    const counted = await withTransaction((tx) =>
      revokePublicLinksOfEmail(tx, {
        email: s.approver.email.toUpperCase(),
        clientIds: [s.bonsai.id],
        now: T1,
      }),
    );
    expect(counted).toEqual({ approvalLinks: 0, galleryLinks: 1, commercialLinks: 0 });
    expect((await reviewerRow(s.bonsaiLink.id)).linkRevokedAt).toEqual(T1);
    expect((await reviewerRow(s.acmeLink.id)).linkRevokedAt).toBeNull();
    // De novo: nada (já está desativado).
    expect(
      await withTransaction((tx) =>
        revokePublicLinksOfEmail(tx, { email: s.approver.email, clientIds: 'all', now: T1 }),
      ),
    ).toEqual({ approvalLinks: 0, galleryLinks: 1, commercialLinks: 0 });
    expect(
      await withTransaction((tx) =>
        revokePublicLinksOfEmail(tx, { email: s.approver.email, clientIds: 'all', now: T1 }),
      ),
    ).toEqual({ approvalLinks: 0, galleryLinks: 0, commercialLinks: 0 });
  });
});

import 'server-only';
import { asc, eq } from 'drizzle-orm';
import { toAuthUser } from '@/server/auth/auth-user';
import { buildRequestContext } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import { galleryReviewers, users } from '@/server/db/schema';
import { decryptSecret } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import type { MailTemplateInput } from '@/server/mail/templates/definitions';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { Recipient } from '@/server/modules/notifications/recipients';
import { publicLinkUrl } from '@/server/modules/public-links/tokens';
import { GalleryMode, GalleryReviewerRole } from '@/shared/enums';
import { GALLERY_ROUTES, type GalleryTab } from '@/shared/galleries-view';
import { galleryPackageText } from '@/shared/rules/galleries';
import { gallerySubmittedPush } from '@/shared/rules/push';
import type { GalleryClientRef } from './access';
import type { GalleryReviewerRow, GalleryRow } from './records';

/**
 * E-mails das galerias (ESPEC-FASES-2-4, F.9). Todos falam de um cliente (`aboutClient`, com o
 * `clientUlid` como marcador da exclusão LGPD) e os que levam link são sensíveis (saem do Redis ao
 * terminar). O PIN nunca vai no e-mail: o convite só avisa que ele chega em mensagem separada.
 */

/** Prefixo público da galeria (`/galeria/<token>`). */
export const GALLERY_LINK_PREFIX = '/galeria/' as const;

/** URL pessoal de uma pessoa a partir do token em claro. */
export function galleryLinkUrl(token: string): string {
  return publicLinkUrl(GALLERY_LINK_PREFIX, token);
}

/**
 * Link atual de uma pessoa, decifrado da cópia guardada (`token_encrypted`): nulo sem link, com o
 * link desativado ou para quem entra pelo portal.
 */
export function currentReviewerLink(
  reviewer: Pick<GalleryReviewerRow, 'tokenEncrypted' | 'linkRevokedAt' | 'userId'>,
): string | null {
  if (reviewer.userId !== null || reviewer.linkRevokedAt !== null) {
    return null;
  }
  if (reviewer.tokenEncrypted === null) {
    return null;
  }
  return galleryLinkUrl(decryptSecret(reviewer.tokenEncrypted));
}

/** Põe na caixa de saída o convite `gallery-invite` de uma pessoa com e-mail. */
export function addGalleryInvite(
  outbox: MailOutbox,
  input: {
    gallery: Pick<
      GalleryRow,
      | 'ulid'
      | 'title'
      | 'mode'
      | 'includedCount'
      | 'allowExtras'
      | 'extraPriceCents'
      | 'selectionDueAt'
      | 'expiresAt'
      | 'pinEncrypted'
    >;
    client: { ulid: string; name: string };
    timeZone: string;
    recipient: { name: string; email: string };
    url: string;
  },
): void {
  const { gallery } = input;
  const selection = gallery.mode === GalleryMode.Selection;
  outbox.add(
    'gallery-invite',
    input.recipient.email,
    {
      recipientName: input.recipient.name,
      clientName: input.client.name,
      galleryTitle: gallery.title,
      galleryUlid: gallery.ulid,
      mode: selection ? 'selection' : 'delivery',
      packageText: selection ? galleryPackageText(gallery) : null,
      dueAt: selection ? (gallery.selectionDueAt?.toISOString() ?? null) : null,
      expiresAt: gallery.expiresAt?.toISOString() ?? null,
      timezone: input.timeZone,
      hasPin: gallery.pinEncrypted !== null,
      galleryUrl: input.url,
    },
    { clientUlid: input.client.ulid },
  );
}

/** Endereço absoluto de uma tela da galeria no painel (e-mails da equipe). */
export function galleryPanelUrl(galleryUlid: string, tab: GalleryTab = 'fotos'): string {
  return `${getEnv().APP_URL}${GALLERY_ROUTES.show(galleryUlid, tab)}`;
}

/** Endereço absoluto da galeria no portal. */
export function galleryPortalUrl(galleryUlid: string): string {
  return `${getEnv().APP_URL}${GALLERY_ROUTES.portalShow(galleryUlid)}`;
}

/** Quem do cliente recebe um aviso da galeria: nome, e-mail e o endereço certo para a pessoa. */
export interface GalleryAudience {
  reviewerId: number;
  name: string;
  email: string;
  url: string;
}

/**
 * As pessoas da galeria que dá para avisar por e-mail: link ativo (não revogado, com e-mail) com o
 * link pessoal decifrado, e quem entra pelo portal com o endereço do portal — só enquanto a
 * `galleryPolicy` ainda deixa essa pessoa ver a galeria (usuário ativo, vinculado ao cliente; com
 * paciente, só quem decide). Quem perdeu o vínculo, foi desativado ou virou visualizador de uma
 * galeria com paciente não recebe mais nada dela (G8, revogação ao perder acesso). `roles` filtra
 * pelo papel: o registrado para quem tem link e, no portal, o de agora (decide quem tem
 * `approvals.decide`, como no `portalGalleryActor`).
 */
export async function galleryAudience(
  db: DbOrTx,
  gallery: Pick<GalleryRow, 'id' | 'ulid' | 'clientId' | 'status' | 'containsPatients'>,
  options: { roles?: readonly GalleryReviewerRole[]; reviewerIds?: readonly number[] } = {},
): Promise<GalleryAudience[]> {
  const rows = await db
    .select({ reviewer: galleryReviewers, user: users })
    .from(galleryReviewers)
    .leftJoin(users, eq(users.id, galleryReviewers.userId))
    .where(eq(galleryReviewers.galleryId, gallery.id))
    .orderBy(asc(galleryReviewers.id));
  const audience: GalleryAudience[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const { reviewer, user } = row;
    if (options.reviewerIds !== undefined && !options.reviewerIds.includes(reviewer.id)) {
      continue;
    }
    let role = reviewer.role;
    let email: string | null = null;
    let url: string | null = null;
    let name = reviewer.name;
    if (reviewer.userId !== null) {
      if (user === null || !user.isActive || user.deletedAt !== null) {
        continue;
      }
      const ctx = await buildRequestContext(toAuthUser(user), db);
      if (!can(ctx, galleryPolicy, 'view', gallery)) {
        continue;
      }
      role = can(ctx, galleryPolicy, 'decide', gallery)
        ? GalleryReviewerRole.Decider
        : GalleryReviewerRole.Reviewer;
      email = user.email;
      name = user.name;
      url = galleryPortalUrl(gallery.ulid);
    } else if (reviewer.email !== null) {
      email = reviewer.email;
      url = currentReviewerLink(reviewer);
    }
    if (options.roles !== undefined && !options.roles.includes(role)) {
      continue;
    }
    if (email === null || url === null || seen.has(email.toLowerCase())) {
      continue;
    }
    seen.add(email.toLowerCase());
    audience.push({ reviewerId: reviewer.id, name, email, url });
  }
  return audience;
}

/** Primeiro nome de quem foi avisado ("Avisamos Dra. Ana."), ou nulo sem ninguém. */
export function audienceLabel(audience: readonly GalleryAudience[]): string | null {
  const [first, second] = audience;
  if (first === undefined) {
    return null;
  }
  return second === undefined ? first.name : `${first.name} e mais ${audience.length - 1}`;
}

/**
 * Depois do commit do envio (F.9): e-mail `gallery-submitted` e push "Escolha recebida — …" à
 * equipe (gestores do cliente ou owner/admin, e quem criou a galeria), e o comprovante
 * `gallery-receipt` para quem enviou (com e-mail). Redis fora não desfaz o envio: só o log.
 */
export async function queueSubmissionNotices(input: {
  actor: {
    channel: 'link' | 'portal';
    reviewer: Pick<GalleryReviewerRow, 'tokenEncrypted' | 'linkRevokedAt' | 'userId'>;
    client: GalleryClientRef;
    email: string | null;
    name: string;
  };
  gallery: Pick<GalleryRow, 'ulid' | 'title' | 'round'>;
  submission: {
    ulid: string;
    itemCount: number;
    extraCount: number;
    extraTotalCents: number;
    submittedAt: Date;
    snapshotSha256: string;
    submittedByName: string;
  };
  team: readonly Recipient[];
  timeZone: string;
  agencyName: string;
}): Promise<void> {
  const { actor, gallery, submission } = input;
  const outbox = new MailOutbox();
  const about = { clientUlid: actor.client.ulid };
  for (const person of input.team) {
    outbox.add(
      'gallery-submitted',
      person.email,
      {
        clientName: actor.client.name,
        galleryTitle: gallery.title,
        galleryUlid: gallery.ulid,
        submittedByName: submission.submittedByName,
        channel: actor.channel,
        itemCount: submission.itemCount,
        extraCount: submission.extraCount,
        extraTotalCents: submission.extraTotalCents,
        submittedAt: submission.submittedAt.toISOString(),
        timezone: input.timeZone,
        galleryUrl: galleryPanelUrl(gallery.ulid, 'escolha'),
      },
      about,
    );
    if (await receivesAgencyPush(person.id, getDb())) {
      outbox.push(
        person.id,
        gallerySubmittedPush({
          clientName: actor.client.name,
          galleryTitle: gallery.title,
          galleryUlid: gallery.ulid,
          round: gallery.round,
          itemCount: submission.itemCount,
        }),
        about,
      );
    }
  }
  const url =
    actor.channel === 'portal'
      ? galleryPortalUrl(gallery.ulid)
      : currentReviewerLink(actor.reviewer);
  if (actor.email !== null && url !== null) {
    outbox.add(
      'gallery-receipt',
      actor.email,
      {
        recipientName: actor.name,
        clientName: actor.client.name,
        galleryTitle: gallery.title,
        galleryUlid: gallery.ulid,
        channel: actor.channel,
        itemCount: submission.itemCount,
        extraCount: submission.extraCount,
        extraTotalCents: submission.extraTotalCents,
        submittedAt: submission.submittedAt.toISOString(),
        timezone: input.timeZone,
        reason: null,
        receiptCode: submission.snapshotSha256.slice(0, 12),
        galleryUrl: url,
      },
      about,
    );
  }
  const result = await outbox.flush();
  if (result.mails.failed > 0 || result.pushes.failed > 0) {
    logger.warn(
      { gallery_ulid: gallery.ulid, mails: result.mails, pushes: result.pushes },
      'Escolha da galeria enviada, mas parte dos avisos não entrou na fila',
    );
  }
}

type AudienceTemplate =
  | 'gallery-deadline-extended'
  | 'gallery-reopened'
  | 'gallery-released'
  | 'gallery-receipt'
  | 'gallery-zip-ready';

/**
 * Um e-mail por pessoa da galeria (o endereço certo de cada uma: link pessoal ou portal), depois
 * do commit. Redis fora não desfaz o que já foi gravado: só o log (sem destinatário nem link).
 */
export async function sendAudienceMail<N extends AudienceTemplate>(
  template: N,
  audience: readonly GalleryAudience[],
  dataFor: (person: GalleryAudience) => MailTemplateInput<N>,
  about: { clientUlid: string; galleryUlid: string },
): Promise<void> {
  if (audience.length === 0) {
    return;
  }
  const outbox = new MailOutbox();
  for (const person of audience) {
    outbox.add(template, person.email, dataFor(person), { clientUlid: about.clientUlid });
  }
  const result = await outbox.flush();
  if (result.mails.failed > 0) {
    logger.warn(
      { gallery_ulid: about.galleryUlid, template, mails: result.mails },
      'Aviso da galeria não entrou na fila de e-mail',
    );
  }
}

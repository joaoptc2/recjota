import 'server-only';
import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { generateToken } from '@/server/auth/tokens';
import type { DbOrTx } from '@/server/db/client';
import { approvalLinks } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { DomainError } from '@/server/lib/errors';
import { APPROVAL_ROUTES, type IssuedLink } from '@/shared/approvals-view';
import { ApprovalLinkScope } from '@/shared/enums';
import { APPROVAL_LIMITS, magicLinkExpiresAt, whatsAppApprovalUrl } from '@/shared/rules/approvals';
import { type ApprovalLinkRow, hashMagicToken, type Person } from './records';

/**
 * Emissão e uso do link mágico (`IssueApprovalLink`, `MagicLinkResolver`).
 * O token em claro (64 letras e números, `crypto`) só existe no retorno da
 * emissão — para o e-mail e para a tela que mostra o link à agência; o banco
 * guarda o SHA-256 (APROVACAO-025, Adaptações para a VPS, item 20). A URL é
 * absoluta a partir do `APP_URL` (nunca do host da requisição, APROVACAO-186).
 */

export interface IssuedLinkRecord {
  link: ApprovalLinkRow;
  token: string;
  url: string;
}

export function magicLinkUrl(token: string): string {
  return `${getEnv().APP_URL}${APPROVAL_ROUTES.post(token)}`;
}

export function batchLinkUrl(token: string): string {
  return `${getEnv().APP_URL}${APPROVAL_ROUTES.batch(token)}`;
}

/**
 * Link de post único (`forPost`, APROVACAO-026): 20 usos, preso à versão
 * atual ("editar o post mata este link"), validade de min(3 × prazo, 168 h).
 */
export async function issuePostLink(
  db: DbOrTx,
  input: {
    post: { id: number; clientId: number; currentVersion: number };
    recipient: Pick<Person, 'email' | 'name'> | null;
    createdBy: number | null;
    deadlineHours: number;
    now: Date;
  },
): Promise<IssuedLinkRecord> {
  const token = generateToken();
  const [link] = await db
    .insert(approvalLinks)
    .values({
      clientId: input.post.clientId,
      postId: input.post.id,
      token: hashMagicToken(token),
      scope: ApprovalLinkScope.SinglePost,
      expiresAt: magicLinkExpiresAt(input.now, input.deadlineHours),
      maxUses: APPROVAL_LIMITS.singleLinkMaxUses,
      recipientEmail: input.recipient?.email ?? null,
      recipientName: input.recipient?.name ?? null,
      boundVersion: input.post.currentVersion,
      createdBy: input.createdBy,
    })
    .returning();
  if (link === undefined) {
    throw new DomainError('Não foi possível emitir o link de aprovação agora. Tente de novo.');
  }
  return { link, token, url: magicLinkUrl(token) };
}

/**
 * Link de lote (`forBatch`, APROVACAO-027): todos os posts aguardando o
 * cliente, 50 usos, sem versão. No Laravel nada o emitia; aqui fica pronto
 * para a fila do passo D2 (e para os testes).
 */
export async function issueBatchLink(
  db: DbOrTx,
  input: {
    clientId: number;
    recipient: Pick<Person, 'email' | 'name'> | null;
    createdBy: number | null;
    deadlineHours: number;
    now: Date;
  },
): Promise<IssuedLinkRecord> {
  const token = generateToken();
  const [link] = await db
    .insert(approvalLinks)
    .values({
      clientId: input.clientId,
      postId: null,
      token: hashMagicToken(token),
      scope: ApprovalLinkScope.Batch,
      expiresAt: magicLinkExpiresAt(input.now, input.deadlineHours),
      maxUses: APPROVAL_LIMITS.batchLinkMaxUses,
      recipientEmail: input.recipient?.email ?? null,
      recipientName: input.recipient?.name ?? null,
      boundVersion: null,
      createdBy: input.createdBy,
    })
    .returning();
  if (link === undefined) {
    throw new DomainError('Não foi possível emitir o link de aprovação agora. Tente de novo.');
  }
  return { link, token, url: batchLinkUrl(token) };
}

/**
 * Conta um uso numa instrução só, só se ainda cabe (`used_count + 1` com a
 * condição `used_count < max_uses`): dois acessos simultâneos não contam um
 * uso só nem passam do limite (no Laravel, valor lido + 1, APROVACAO-304).
 * `false` = o limite chegou (ou o link foi revogado) nesse meio-tempo.
 */
export async function consumeLinkUse(db: DbOrTx, linkId: number, now: Date): Promise<boolean> {
  const rows = await db
    .update(approvalLinks)
    .set({ usedCount: sql`${approvalLinks.usedCount} + 1`, lastUsedAt: now })
    .where(
      and(
        eq(approvalLinks.id, linkId),
        isNull(approvalLinks.revokedAt),
        lt(approvalLinks.usedCount, approvalLinks.maxUses),
      ),
    )
    .returning({ id: approvalLinks.id });
  return rows.length > 0;
}

/** Forma que a tela recebe (com o WhatsApp pronto). */
export function toIssuedLink(
  record: IssuedLinkRecord,
  context: { clientName: string; scheduledAt: Date | null; timeZone: string },
): IssuedLink {
  return {
    recipientName: record.link.recipientName,
    recipientEmail: record.link.recipientEmail,
    url: record.url,
    whatsAppUrl: whatsAppApprovalUrl({
      clientName: context.clientName,
      scheduledAt: context.scheduledAt,
      timeZone: context.timeZone,
      url: record.url,
    }),
  };
}

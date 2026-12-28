import 'server-only';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import { generateToken } from '@/server/auth/tokens';
import type { DbOrTx } from '@/server/db/client';
import { approvalLinks } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { DomainError } from '@/server/lib/errors';
import { APPROVAL_ROUTES, type IssuedLink } from '@/shared/approvals-view';
import { ApprovalLinkAccess, ApprovalLinkScope } from '@/shared/enums';
import { APPROVAL_LIMITS, magicLinkExpiresAt, whatsAppApprovalUrl } from '@/shared/rules/approvals';
import { type ApprovalLinkRow, hashMagicToken } from './records';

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
 * Destinatário gravado no link (`forPost($post, $email, $nome)` do Laravel): e-mail e nome
 * do aprovador; nenhum dos dois no link avulso. Só com nome, sem e-mail, vem de dado
 * importado do Laravel e da reemissão de um link assim, que guarda o mesmo nome (LT-01).
 */
export interface LinkRecipient {
  email: string | null;
  name: string | null;
}

/**
 * Link de post único (`forPost`, APROVACAO-026): 20 usos, preso à versão
 * atual ("editar o post mata este link"), validade de min(3 × prazo, 168 h).
 * `access` (ESPEC-FASE-5, A-D6): o que o link deixa fazer, gravado na emissão — o do papel da
 * pessoa (`linkAccessFor`), ou o escolhido em "Gerar link" no avulso; sem ele, `decide` (o link
 * de hoje).
 */
export async function issuePostLink(
  db: DbOrTx,
  input: {
    post: { id: number; clientId: number; currentVersion: number };
    recipient: LinkRecipient | null;
    createdBy: number | null;
    deadlineHours: number;
    now: Date;
    access?: ApprovalLinkAccess;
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
      access: input.access ?? ApprovalLinkAccess.Decide,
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
 * para a fila do passo D2 (e para os testes). `access` (A-D6; gancho da revisão adversarial
 * para a pauta da trilha A3, que só chama e não edita este arquivo): o do papel da pessoa, ou o
 * escolhido no avulso; sem ele, `decide`.
 */
export async function issueBatchLink(
  db: DbOrTx,
  input: {
    clientId: number;
    recipient: LinkRecipient | null;
    createdBy: number | null;
    deadlineHours: number;
    now: Date;
    access?: ApprovalLinkAccess;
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
      access: input.access ?? ApprovalLinkAccess.Decide,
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

/**
 * Revoga os links mágicos ainda válidos (não revogados e não vencidos), de
 * post e de lote, enviados a um e-mail — comparado sem diferenciar
 * maiúsculas —, nos clientes dados (`'all'`: em todos). Chamado na mesma
 * transação de "Remover acesso" (o cliente da página), de "Mudar papel" de
 * aprovador para outro papel (os clientes vinculados) e da desativação (todos):
 * quem perde o acesso deixa de abrir e de decidir pelo link que já recebeu
 * (divergência de segurança do Laravel, APROVACAO-329; ARQUITETURA §16 e
 * §21). Trava só as linhas de link: a decisão (post → link) que chegar depois
 * espera esta transação e recusa o link revogado com 410. Devolve quantos
 * links foram revogados.
 */
export async function revokeValidLinksOfEmail(
  db: DbOrTx,
  input: { email: string; clientIds: readonly number[] | 'all'; now: Date },
): Promise<number> {
  if (input.clientIds !== 'all' && input.clientIds.length === 0) {
    return 0;
  }
  const rows = await db
    .update(approvalLinks)
    .set({ revokedAt: input.now })
    .where(
      and(
        input.clientIds === 'all'
          ? undefined
          : inArray(approvalLinks.clientId, [...input.clientIds]),
        isNull(approvalLinks.revokedAt),
        gt(approvalLinks.expiresAt, input.now),
        sql`lower(${approvalLinks.recipientEmail}) = lower(${input.email})`,
      ),
    )
    .returning({ id: approvalLinks.id });
  return rows.length;
}

/** Forma que a tela recebe (com o WhatsApp pronto). */
export function toIssuedLink(
  record: IssuedLinkRecord,
  context: { clientName: string; scheduledAt: Date | null; timeZone: string },
): IssuedLink {
  return {
    recipientName: record.link.recipientName,
    recipientEmail: record.link.recipientEmail,
    accessLabel: ApprovalLinkAccess.label(record.link.access),
    url: record.url,
    whatsAppUrl: whatsAppApprovalUrl({
      clientName: context.clientName,
      scheduledAt: context.scheduledAt,
      timeZone: context.timeZone,
      url: record.url,
    }),
  };
}

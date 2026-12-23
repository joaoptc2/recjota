import 'server-only';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { type DbOrTx, getDb, type Transaction } from '@/server/db/client';
import { commercialLinks } from '@/server/db/schema';
import {
  issuePublicToken,
  type PublicTokenPrefix,
  parsePublicToken,
  publicLinkUrl,
  recordPublicOpen,
} from '@/server/modules/public-links';
import { CommercialLinkPurpose, CommercialLinkRevokedReason } from '@/shared/enums';
import { QUOTE_VALIDITY, quoteLinkExpiresAt } from '@/shared/rules/commercial/validity';
import type { CommercialLinkRow } from './records';

/**
 * Links públicos do comercial (ESPEC-FASES-2-4, A.4 e G.5.1; passo C2), sobre as peças de
 * `src/server/modules/public-links`: o token de 64 letras e números só existe no retorno da emissão
 * (para o e-mail, o WhatsApp e o "Copiar link"); o banco guarda o SHA-256 (`token_hash`). Cada envio
 * gera um link novo e revoga o anterior do mesmo destinatário (reenvio, lembrete), como as aprovações.
 *
 * - Orçamento: `/orcamento/<token>`, alvo = orçamento + versão; vale até `expires_at` da versão + 30
 *   dias (só para ler o estado e baixar o comprovante; aceitar respeita a validade do orçamento).
 * - Contrato: `/contrato/<token>`, alvo = signatário; vale até o prazo de assinatura.
 *
 * `resolveCommercialLink` não consulta o banco com lixo na URL (`parsePublicToken`) e devolve o
 * primeiro motivo de indisponibilidade na ordem de A.4 (substituído → revogado → vencido). Quem
 * chama confere o resto (cliente arquivado, versão viva, orçamento cancelado), já dentro das travas.
 */

/** Por quanto tempo o link do orçamento continua abrindo depois do vencimento (só leitura). */
export const QUOTE_LINK_READ_GRACE_MS = QUOTE_VALIDITY.linkGraceDays * 86_400_000;

/** Janela em que reabrir o link conta como uma abertura só (10 minutos; galerias usam 30). */
export const COMMERCIAL_OPEN_WINDOW_SECONDS = 10 * 60;

const PREFIX_BY_PURPOSE: Readonly<Record<CommercialLinkPurpose, PublicTokenPrefix>> = Object.freeze(
  {
    [CommercialLinkPurpose.QuoteAcceptance]: '/orcamento/',
    [CommercialLinkPurpose.ContractSignature]: '/contrato/',
  },
);

export type CommercialLinkTarget =
  | {
      purpose: typeof CommercialLinkPurpose.QuoteAcceptance;
      quoteId: number;
      quoteVersionId: number;
    }
  | { purpose: typeof CommercialLinkPurpose.ContractSignature; contractSignerId: number };

export interface CommercialLinkRecipient {
  name: string | null;
  email: string | null;
  phone?: string | null;
}

export interface IssuedCommercialLink {
  link: CommercialLinkRow;
  /** O token em claro: só existe aqui. */
  token: string;
  /** A URL pública absoluta, a partir do `APP_URL`. */
  url: string;
}

/** A validade do link do orçamento: a da versão + 30 dias (regra única em `validity.ts`). */
export { quoteLinkExpiresAt };

/** A URL pública de um token já emitido (só no envio e no "Copiar link"). */
export function commercialLinkUrl(purpose: CommercialLinkPurpose, token: string): string {
  return publicLinkUrl(PREFIX_BY_PURPOSE[purpose], token);
}

/**
 * Emite um link novo para o destinatário (o e-mail é gravado em minúsculas). Quem chama já travou o
 * documento e revoga o anterior do mesmo destinatário (`revokeCommercialLinks` com `reissued`).
 */
export async function issueCommercialLink(
  tx: Transaction,
  target: CommercialLinkTarget,
  recipient: CommercialLinkRecipient,
  expiresAt: Date,
  createdBy: number | null,
): Promise<IssuedCommercialLink> {
  if (Number.isNaN(expiresAt.getTime())) {
    throw new RangeError('A validade do link precisa ser uma data.');
  }
  const { token, tokenHash } = issuePublicToken();
  const [link] = await tx
    .insert(commercialLinks)
    .values({
      tokenHash,
      purpose: target.purpose,
      quoteId: target.purpose === CommercialLinkPurpose.QuoteAcceptance ? target.quoteId : null,
      quoteVersionId:
        target.purpose === CommercialLinkPurpose.QuoteAcceptance ? target.quoteVersionId : null,
      contractSignerId:
        target.purpose === CommercialLinkPurpose.ContractSignature ? target.contractSignerId : null,
      recipientName: recipient.name?.trim() || null,
      recipientEmail: recipient.email?.trim().toLowerCase() || null,
      recipientPhone: recipient.phone?.trim() || null,
      expiresAt,
      createdBy,
    })
    .returning();
  if (link === undefined) {
    throw new Error('O link não foi gravado.');
  }
  return { link, token, url: commercialLinkUrl(target.purpose, token) };
}

export type CommercialLinkUnavailable = 'superseded' | 'revoked' | 'expired';

export type ResolvedCommercialLink =
  | { status: 'not_found' }
  | { status: 'unavailable'; reason: CommercialLinkUnavailable; link: CommercialLinkRow }
  | { status: 'ok'; link: CommercialLinkRow };

/** O motivo de o link não abrir (ou `null`), na ordem de A.4: substituído → revogado → vencido. */
export function commercialLinkUnavailableReason(
  link: Pick<CommercialLinkRow, 'revokedAt' | 'revokedReason' | 'expiresAt'>,
  now: Date,
): CommercialLinkUnavailable | null {
  if (link.revokedAt !== null) {
    return link.revokedReason === CommercialLinkRevokedReason.Superseded ? 'superseded' : 'revoked';
  }
  if (link.expiresAt.getTime() <= now.getTime()) {
    return 'expired';
  }
  return null;
}

/**
 * O link do token da URL, sem escopo de tenant (quem abre não tem conta). Token malformado ou de
 * outro propósito (um token de contrato em `/orcamento/`) → `not_found`, como o inexistente.
 */
export async function resolveCommercialLink(
  token: unknown,
  purpose: CommercialLinkPurpose,
  options: { now?: Date; db?: DbOrTx } = {},
): Promise<ResolvedCommercialLink> {
  const tokenHash = parsePublicToken(token);
  if (tokenHash === null) {
    return { status: 'not_found' };
  }
  const db = options.db ?? getDb();
  const [link] = await db
    .select()
    .from(commercialLinks)
    .where(and(eq(commercialLinks.tokenHash, tokenHash), eq(commercialLinks.purpose, purpose)))
    .limit(1);
  if (link === undefined) {
    return { status: 'not_found' };
  }
  const reason = commercialLinkUnavailableReason(link, options.now ?? new Date());
  return reason === null ? { status: 'ok', link } : { status: 'unavailable', reason, link };
}

export interface RevokeCommercialLinksFilter {
  /** Todos os links válidos da versão do orçamento (versão substituída, orçamento cancelado). */
  quoteVersionId?: number;
  /** Todos os links válidos do orçamento. */
  quoteId?: number;
  /** Todos os links válidos do signatário (troca de e-mail, versão corrigida). */
  contractSignerId?: number;
  /** Só os do destinatário (reenvio e lembrete: o link novo substitui o anterior). */
  recipientEmail?: string;
  /** Um link só ("Revogar link"). */
  linkId?: number;
}

/**
 * Revoga os links **válidos** que batem com o filtro (o já revogado fica com o motivo dele) e
 * devolve quantos. Quem chama já segura a trava do documento. Filtro vazio é bug: lança.
 */
export async function revokeCommercialLinks(
  tx: Transaction,
  filter: RevokeCommercialLinksFilter,
  reason: CommercialLinkRevokedReason,
  now: Date,
): Promise<number> {
  const conditions = [
    filter.quoteVersionId === undefined
      ? undefined
      : eq(commercialLinks.quoteVersionId, filter.quoteVersionId),
    filter.quoteId === undefined ? undefined : eq(commercialLinks.quoteId, filter.quoteId),
    filter.contractSignerId === undefined
      ? undefined
      : eq(commercialLinks.contractSignerId, filter.contractSignerId),
    filter.recipientEmail === undefined
      ? undefined
      : sql`lower(${commercialLinks.recipientEmail}) = ${filter.recipientEmail.trim().toLowerCase()}`,
    filter.linkId === undefined ? undefined : eq(commercialLinks.id, filter.linkId),
  ].filter((condition) => condition !== undefined);
  if (conditions.length === 0) {
    throw new Error('Revogar links do comercial exige um filtro (documento, signatário ou link).');
  }
  const revoked = await tx
    .update(commercialLinks)
    .set({ revokedAt: now, revokedReason: reason })
    .where(
      and(isNull(commercialLinks.revokedAt), gt(commercialLinks.expiresAt, now), ...conditions),
    )
    .returning({ id: commercialLinks.id });
  return revoked.length;
}

/**
 * Conta a abertura do link (só informativo: abrir nunca muda estado de negócio). No máximo uma por
 * janela de 10 minutos por link, e nunca a do robô que monta a prévia (WhatsApp, redes); Redis fora →
 * `ServiceUnavailableError`. Devolve `true` quando contou (quem chama grava o evento
 * `quote.link_opened`, já com a trava do documento).
 */
export async function countCommercialLinkOpen(
  link: Pick<CommercialLinkRow, 'id' | 'ulid'>,
  userAgent: string | null | undefined,
  options: { db?: DbOrTx; now?: Date } = {},
): Promise<boolean> {
  const counted = await recordPublicOpen(`commercial-link:${link.ulid}`, {
    windowSeconds: COMMERCIAL_OPEN_WINDOW_SECONDS,
    userAgent,
  });
  if (!counted) {
    return false;
  }
  await (options.db ?? getDb())
    .update(commercialLinks)
    .set({
      openCount: sql`${commercialLinks.openCount} + 1`,
      lastOpenedAt: options.now ?? new Date(),
    })
    .where(eq(commercialLinks.id, link.id));
  return true;
}

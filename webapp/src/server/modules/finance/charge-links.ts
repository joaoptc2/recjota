import 'server-only';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clients,
  commercialSettings,
  financeChargeLinks,
  financeEntries,
} from '@/server/db/schema';
import { createLogger } from '@/server/lib/logger';
import {
  issuePublicToken,
  parsePublicToken,
  publicLinkUrl,
  recordPublicOpen,
} from '@/server/modules/public-links';
import type { FinanceChargeChannel, FinanceChargeLinkRevokedReason } from '@/shared/enums';
import type { FinancePixBlockData } from '@/shared/finance-view';
import { formatCnpj, isValidCnpj } from '@/shared/rules/br-document';
import { chargeLinkExpiresAt, collectibleBalance } from '@/shared/rules/finance';
import { buildPixBrCode, pixTxid } from '@/shared/rules/pix-brcode';
import { pixQrSvg } from './pix-qr';
import type { FinanceEntryRow } from './records';
import type { FinancePixSettings } from './settings';

/**
 * Links de cobrança `/pagar/<token>` (ESPEC-FASES-2-4, A.4, H.3.2 e H.9; passo F4-6), sobre as peças
 * de `src/server/modules/public-links`: o token de 64 letras e números só existe no retorno da
 * emissão (para o WhatsApp, o e-mail e o "Copiar link"); o banco guarda o SHA-256 (`token_hash`).
 * Cada envio gera um link novo (canal `email`, `whatsapp`, `copy` ou `reminder`); o lembrete revoga
 * só o lembrete anterior do mesmo título. O link vale até `max(vencimento, hoje) + 60 dias` (fim do
 * dia em Recife) e não é revogado quando o título é pago (a página passa a dizer "Pago em …") nem
 * quando a chave Pix muda (o QR é montado na hora com a chave nova).
 *
 * Também aqui: o bloco do Pix (`chargePixBlock`), usado pela página do link e pelo portal (F4-7 e
 * F4-12), com o valor sempre no **saldo** do título no instante em que a página abre.
 */

const log = createLogger({ component: 'finance-charge' });

export type FinanceChargeLinkRow = typeof financeChargeLinks.$inferSelect;

/** Janela em que reabrir o link conta como uma abertura só (10 minutos, A.4). */
export const CHARGE_OPEN_WINDOW_SECONDS = 10 * 60;

/** A URL pública de um token já emitido (só na emissão). */
export function chargeLinkUrl(token: string): string {
  return publicLinkUrl('/pagar/', token);
}

export interface IssuedChargeLink {
  link: FinanceChargeLinkRow;
  /** O token em claro: só existe aqui. */
  token: string;
  url: string;
}

/**
 * Grava um link novo do título (quem chama já travou o título, `FOR UPDATE`, e conferiu que é um a
 * receber em aberto, com cliente). A validade sai do vencimento e do relógio do banco (`now`).
 */
export async function insertChargeLink(
  db: DbOrTx,
  input: {
    entry: Pick<FinanceEntryRow, 'id' | 'clientId' | 'dueOn'>;
    channel: FinanceChargeChannel;
    createdBy: number | null;
    now: Date;
  },
): Promise<IssuedChargeLink> {
  if (input.entry.clientId === null) {
    throw new Error('O link de cobrança é de um título a receber com cliente.');
  }
  const { token, tokenHash } = issuePublicToken();
  const [link] = await db
    .insert(financeChargeLinks)
    .values({
      tokenHash,
      clientId: input.entry.clientId,
      entryId: input.entry.id,
      channel: input.channel,
      expiresAt: chargeLinkExpiresAt(input.entry.dueOn, input.now),
      createdBy: input.createdBy,
    })
    .returning();
  if (link === undefined) {
    throw new Error('O link de cobrança não foi gravado.');
  }
  return { link, token, url: chargeLinkUrl(token) };
}

/**
 * Revoga os links **válidos** do título (o já revogado ou vencido fica como está) e devolve quantos.
 * `channel` restringe a um canal (o lembrete revoga só o lembrete anterior); `linkId`, a um link.
 */
export async function revokeValidChargeLinks(
  db: DbOrTx,
  input: {
    entryId: number;
    reason: FinanceChargeLinkRevokedReason;
    revokedBy: number | null;
    now: Date;
    channel?: FinanceChargeChannel;
    linkId?: number;
  },
): Promise<number> {
  const revoked = await db
    .update(financeChargeLinks)
    .set({
      revokedAt: input.now,
      revokedReason: input.reason,
      revokedBy: input.revokedBy,
      updatedAt: input.now,
    })
    .where(
      and(
        eq(financeChargeLinks.entryId, input.entryId),
        isNull(financeChargeLinks.revokedAt),
        gt(financeChargeLinks.expiresAt, input.now),
        input.channel === undefined ? undefined : eq(financeChargeLinks.channel, input.channel),
        input.linkId === undefined ? undefined : eq(financeChargeLinks.id, input.linkId),
      ),
    )
    .returning({ id: financeChargeLinks.id });
  return revoked.length;
}

export interface ResolvedChargeLink {
  link: FinanceChargeLinkRow;
  entry: FinanceEntryRow;
  client: { id: number; ulid: string; name: string; deletedAt: Date | null };
}

/**
 * O link do token da URL com o título e o cliente, sem escopo de tenant (quem abre não tem conta) e
 * sem trava. Token malformado não consulta o banco (`parsePublicToken`); inexistente → `null`.
 */
export async function findChargeLink(
  token: unknown,
  db: DbOrTx = getDb(),
): Promise<ResolvedChargeLink | null> {
  const tokenHash = parsePublicToken(token);
  if (tokenHash === null) {
    return null;
  }
  const [row] = await db
    .select({
      link: financeChargeLinks,
      entry: financeEntries,
      client: {
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        deletedAt: clients.deletedAt,
      },
    })
    .from(financeChargeLinks)
    .innerJoin(financeEntries, eq(financeEntries.id, financeChargeLinks.entryId))
    .innerJoin(clients, eq(clients.id, financeChargeLinks.clientId))
    .where(eq(financeChargeLinks.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

/** Trava o link (depois do título, na ordem global do módulo). */
export async function lockChargeLink(db: DbOrTx, id: number): Promise<FinanceChargeLinkRow | null> {
  const [link] = await db
    .select()
    .from(financeChargeLinks)
    .where(eq(financeChargeLinks.id, id))
    .for('update')
    .limit(1);
  return link ?? null;
}

/** O link deixou de valer (revogado ou vencido) no instante `now`? */
export function chargeLinkInvalid(
  link: Pick<FinanceChargeLinkRow, 'revokedAt' | 'expiresAt'>,
  now: Date,
): { revoked: boolean; expired: boolean } {
  return {
    revoked: link.revokedAt !== null,
    expired: link.expiresAt.getTime() <= now.getTime(),
  };
}

/**
 * Conta a abertura (só informativo: abrir nunca muda estado de negócio). No máximo uma por janela de
 * 10 minutos por link, e nunca a do robô que monta a prévia (WhatsApp, redes). Falha só vai para o
 * log: quem abriu continua vendo a cobrança.
 */
export async function countChargeLinkOpen(
  link: Pick<FinanceChargeLinkRow, 'id' | 'ulid'>,
  userAgent: string | null,
  now: Date,
): Promise<boolean> {
  try {
    const counted = await recordPublicOpen(`finance-charge-link:${link.ulid}`, {
      windowSeconds: CHARGE_OPEN_WINDOW_SECONDS,
      userAgent,
    });
    if (!counted) {
      return false;
    }
    await getDb()
      .update(financeChargeLinks)
      .set({
        openCount: sql`${financeChargeLinks.openCount} + 1`,
        firstOpenedAt: sql`coalesce(${financeChargeLinks.firstOpenedAt}, ${now.toISOString()}::timestamptz)`,
        lastOpenedAt: now,
      })
      .where(eq(financeChargeLinks.id, link.id));
    return true;
  } catch (error) {
    log.warn({ err: error, link_ulid: link.ulid }, 'Cobrança: a abertura do link não foi contada');
    return false;
  }
}

/**
 * O bloco do Pix do título (página do link e portal): código copia e cola com o **saldo**, o QR em
 * SVG e o recebedor para conferir. `null` quando não há o que cobrar (pago, cancelado, saldo zero)
 * ou quando a chave Pix ainda não foi configurada (a página mostra só o boleto, se houver). O código
 * nunca vai para log, evento ou e-mail. `receiverDocument` é o CNPJ para conferir o recebedor
 * (`agencyReceiverDocument`), ou `null` enquanto não houver um válido cadastrado.
 */
export function chargePixBlock(
  entry: Pick<FinanceEntryRow, 'ulid' | 'status' | 'amountCents' | 'paidCents' | 'code'>,
  pix: FinancePixSettings | null,
  receiverDocument: string | null,
): FinancePixBlockData | null {
  const balance = collectibleBalance({
    status: entry.status,
    amountCents: Number(entry.amountCents),
    paidCents: Number(entry.paidCents),
  });
  if (balance === null || pix === null) {
    return null;
  }
  try {
    const brcode = buildPixBrCode({
      key: pix.key,
      merchantName: pix.merchantName,
      merchantCity: pix.merchantCity,
      amountCents: balance,
      txid: entry.code === null ? '***' : pixTxid(entry.code),
    });
    return {
      brcode,
      qrSvg: pixQrSvg(brcode, balance),
      amountCents: balance,
      merchantName: pix.merchantName,
      receiverDocument,
    };
  } catch (error) {
    // Configuração gravada que não monta BR Code (não deveria acontecer: o Zod confere na gravação).
    log.error(
      { err: error instanceof Error ? error.message : 'erro', entry_ulid: entry.ulid },
      'Cobrança: a chave Pix configurada não montou o código Pix; a página sai sem Pix',
    );
    return null;
  }
}

/**
 * O CNPJ para conferir o recebedor do Pix: o de Configurações › Comercial
 * (`commercial_settings.contractor_document`), formatado, só quando cadastrado e válido. Em branco
 * (instalação nova, decisão C-D16) ou inválido (linha antiga) → `null`, e a página mostra só o nome.
 * Nunca o CNPJ de `SITE`.
 */
export async function agencyReceiverDocument(db: DbOrTx = getDb()): Promise<string | null> {
  const [row] = await db
    .select({ document: commercialSettings.contractorDocument })
    .from(commercialSettings)
    .limit(1);
  const document = row?.document ?? '';
  return isValidCnpj(document) ? formatCnpj(document) : null;
}

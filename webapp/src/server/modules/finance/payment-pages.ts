import 'server-only';
import { eq } from 'drizzle-orm';
import { getRequestContext, type RequestContext } from '@/server/authz/context';
import { financeEntryPolicy } from '@/server/authz/policies';
import { assertCan, can, FORBIDDEN_MESSAGE, isClient } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { financeFiles } from '@/server/db/schema';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import { ForbiddenError, NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { getShellBranding } from '@/server/modules/shell/queries';
import { FinanceFileKind } from '@/shared/enums';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import {
  chargeEyebrow,
  type FinanceChargePageData,
  type FinancePixBlockData,
  type FinancePortalPaymentDetail,
  type FinancePortalSummary,
} from '@/shared/finance-view';
import { payerWhatsAppText } from '@/shared/rules/finance-charge';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { agencyReceiverDocument, chargePixBlock } from './charge-links';
import { notifyPayerPaid, notifyPayerPaidInPortal, openChargeLink } from './charge-public';
import { deliverFinanceFile, type FinanceFileDelivery } from './files';
import { portalPaymentDetail, portalPaymentsSummary } from './queries';
import { entryRecordOf, findEntryByUlid } from './records';
import { getFinanceSettings } from './settings';

/**
 * Leituras e funções prontas das telas de pagamento do cliente (ESPEC-FASES-2-4, H.2.5, H.2.6, H.7
 * e H.9; passo F4-12). As regras ficam nos casos de uso da cobrança (F4-6, `charge-public.ts`) e
 * nas consultas do portal (F4-7, `queries.ts`); aqui só se junta o que a tela precisa:
 *
 * - `loadPublicChargePage(token)`: o `openChargeLink` com o nome da agência e os estados próprios
 *   da página (limite estourado e Redis fora → tela própria, 200; token inexistente → `not_found`,
 *   e a página chama `notFound()`);
 * - `loadPortalPayment(ctx, ulid)`: o detalhe do portal com o bloco do Pix (o código e o QR com o
 *   saldo de agora) quando o título está em aberto e o cliente pode pagar;
 * - `deliverPortalPaymentFile(ctx, entryUlid, fileUlid)`: o arquivo do portal só quando é do
 *   próprio título (ou o PDF da nota que o cobre) e visível ao cliente;
 * - `notifyPaidByLinkAction` e `notifyPaidInPortalAction`: o "Já paguei" pelo link e pelo portal,
 *   devolvendo `ActionResult` com a mensagem da tela.
 *
 * O token nunca volta no retorno das ações nem vai para o log.
 */

/** Campo do recado no "Já paguei" (o mesmo nome do schema da cobrança). */
export const PAYER_MESSAGE_FIELD = 'message';

// ---------------------------------------------------------------------------
// Página pública `/pagar/<token>`

export type PublicChargePage =
  | { kind: 'not_found' }
  | { kind: 'blocked'; agencyName: string; title: string; message: string; testId: string }
  | {
      kind: 'state';
      agencyName: string;
      state: 'paid' | 'canceled' | 'unavailable';
      title: string;
      message: string;
      eyebrow: string | null;
      /** No pago: a página resumida (nota fiscal e arquivos visíveis). */
      page: FinanceChargePageData | null;
      /** Primeira mensagem do **Falar com a {agência}** ("…sobre a cobrança 2026/0123."). */
      contactMessage: string;
    }
  | { kind: 'open'; agencyName: string; eyebrow: string; page: FinanceChargePageData };

export async function loadPublicChargePage(token: string): Promise<PublicChargePage> {
  const agencyName = (await getShellBranding()).name;
  let opened: Awaited<ReturnType<typeof openChargeLink>>;
  try {
    opened = await openChargeLink(token);
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      return {
        kind: 'blocked',
        agencyName,
        title: T.serviceDownTitle,
        message: T.serviceDown,
        testId: 'charge-service-down',
      };
    }
    throw error;
  }
  switch (opened.state) {
    case 'not_found':
      return { kind: 'not_found' };
    case 'rate_limited':
      return {
        kind: 'blocked',
        agencyName,
        title: T.stateTitles.rate_limited,
        message: opened.message,
        testId: 'charge-rate-limited',
      };
    case 'unavailable':
      return {
        kind: 'state',
        agencyName: opened.agencyName,
        state: 'unavailable',
        title: T.stateTitles.unavailable,
        message: opened.message,
        eyebrow: null,
        page: null,
        contactMessage: T.contactMessage,
      };
    case 'paid':
    case 'canceled':
      return {
        kind: 'state',
        agencyName: opened.page.agencyName,
        state: opened.state,
        title: T.stateTitles[opened.state],
        message: opened.message ?? '',
        eyebrow: opened.page.code === '' ? null : chargeEyebrow(opened.page.code),
        page: opened.state === 'paid' ? opened.page : null,
        contactMessage:
          opened.page.code === '' ? T.contactMessage : payerWhatsAppText(opened.page.code),
      };
    case 'open':
      return {
        kind: 'open',
        agencyName: opened.page.agencyName,
        eyebrow: chargeEyebrow(opened.page.code),
        page: opened.page,
      };
  }
}

// ---------------------------------------------------------------------------
// Portal: cartão do "Seu painel" e `/portal/pagamentos/<ulid>`

/**
 * O cartão de Pagamentos do "Seu painel" (A.18, H.2.6): só para quem abre Pagamentos (o
 * client_admin, `finance.portal`); para os outros, `null` (nem a contagem sai). Com N em aberto, o
 * cartão "Você tem N pagamento(s) em aberto"; com zero, o link discreto para Pagamentos.
 */
export async function portalPaymentsHome(
  ctx: RequestContext,
): Promise<FinancePortalSummary | null> {
  if (!isClient(ctx) || !can(ctx, financeEntryPolicy, 'viewAny')) {
    return null;
  }
  return portalPaymentsSummary(ctx);
}

export interface PortalPaymentPage {
  detail: FinancePortalPaymentDetail;
  eyebrow: string | null;
  /** O bloco do Pix (só no título em aberto que o cliente pode pagar, com a chave cadastrada). */
  pix: FinancePixBlockData | null;
}

/**
 * O detalhe do portal (403 pela policy para título de outro cliente, oculto ou cancelado; 404 para
 * ULID inexistente ou malformado) com o Pix montado na hora com o saldo.
 */
export async function loadPortalPayment(
  ctx: RequestContext,
  entryUlid: string,
): Promise<PortalPaymentPage> {
  const detail = await portalPaymentDetail(ctx, entryUlid);
  let pix: FinancePixBlockData | null = null;
  if (detail.canPay) {
    const entry = await findEntryByUlid(entryUlid);
    const settings = await getFinanceSettings();
    pix = chargePixBlock(entry, settings.pix, await agencyReceiverDocument());
  }
  return {
    detail,
    eyebrow: detail.code === null ? null : chargeEyebrow(detail.code),
    pix,
  };
}

/** Título da aba: "Cobrança 2026/0123" (ou só "Pagamento" sem código). */
export function portalPaymentTitle(page: PortalPaymentPage): string {
  return page.detail.code === null ? T.portalTitle : `Cobrança ${page.detail.code}`;
}

/**
 * Arquivo do portal (`/portal/pagamentos/<ulid>/arquivo/<fileUlid>`): o título precisa ser visível
 * ao cliente (policy), e o arquivo precisa ser dele (ou o PDF da nota que o cobre) e "visível ao
 * cliente" (`financeFilePolicy`, dentro de `deliverFinanceFile`). Arquivo de outro título → 404,
 * sem dizer por quê.
 */
export async function deliverPortalPaymentFile(
  ctx: RequestContext,
  entryUlid: string,
  fileUlid: string,
): Promise<FinanceFileDelivery> {
  const notFound = new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  if (!isUlid(fileUlid)) {
    throw notFound;
  }
  const entry = await findEntryByUlid(entryUlid);
  if (!isClient(ctx)) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'view' } });
  }
  assertCan(ctx, financeEntryPolicy, 'view', entryRecordOf(entry));
  const [file] = await getDb()
    .select({
      entryId: financeFiles.entryId,
      invoiceId: financeFiles.invoiceId,
      kind: financeFiles.kind,
    })
    .from(financeFiles)
    .where(eq(financeFiles.ulid, fileUlid))
    .limit(1);
  const belongs =
    file !== undefined &&
    (file.entryId === entry.id ||
      (file.invoiceId !== null &&
        file.invoiceId === entry.invoiceId &&
        file.kind === FinanceFileKind.InvoicePdf));
  if (!belongs) {
    throw notFound;
  }
  return deliverFinanceFile(ctx, fileUlid);
}

// ---------------------------------------------------------------------------
// "Já paguei"

function payerMessage(formData: FormData): string {
  return formText(formData, PAYER_MESSAGE_FIELD) ?? '';
}

/** **Avisar que paguei** pelo link (a página liga o token por `.bind`). */
export async function notifyPaidByLinkAction(
  token: string,
  formData: FormData,
): Promise<ActionResult> {
  const message = payerMessage(formData);
  try {
    const done = await notifyPayerPaid(token, { message });
    return { ok: true, message: done.message };
  } catch (error) {
    return actionFailure(error, { values: { [PAYER_MESSAGE_FIELD]: message } });
  }
}

/** **Avisar que paguei** no portal (a página liga o ULID do título por `.bind`). */
export async function notifyPaidInPortalAction(
  entryUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const message = payerMessage(formData);
  try {
    const ctx = await getRequestContext();
    const done = await notifyPayerPaidInPortal(ctx, { entryUlid, message });
    return { ok: true, message: done.message };
  } catch (error) {
    return actionFailure(error, { values: { [PAYER_MESSAGE_FIELD]: message } });
  }
}

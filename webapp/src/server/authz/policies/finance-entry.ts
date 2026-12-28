import 'server-only';
import { FinanceDirection, FinanceEntryStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import {
  allows,
  allowsGlobally,
  definePolicy,
  isAgency,
  isClient,
  seesEveryClient,
} from '../policy';
import type { FinanceEntryRecord } from './records';

/**
 * Título a receber ou a pagar (ESPEC-FASES-2-4, H.4; só do webapp, sem model no Laravel).
 *
 * - A receber: ver, cobrar e registrar contato com `finance.receivables` no cliente alcançado
 *   (`allows`): owner e admin em todos, o gestor só nos vinculados (E.1, I8). O anonimizado pela
 *   exclusão LGPD (sem cliente) só quem vê o financeiro inteiro vê, e nada muda mais nele.
 * - A pagar: da agência (`finance.view` global, mesmo ligado a um cliente para a margem). O gestor
 *   não vê.
 * - Criar, editar, parcelar, cancelar, reabrir, receber, estornar e mexer na nota:
 *   `finance.manage` (owner e admin).
 * - Portal: o `client_admin` (`finance.portal`) vê o a receber do próprio cliente marcado "Mostrar
 *   ao cliente no portal", nunca o cancelado, e paga o que está em aberto.
 * - Nunca se apaga pela tela (`delete` sempre falso): sai só cancelado; a única exclusão é a LGPD.
 * - O pagador pelo link `/pagar/<token>` não tem usuário: o caso de uso confere o token (H.9).
 */

const W = WebappPermission;

const anonymized = (entry: FinanceEntryRecord) => (entry.anonymizedAt ?? null) !== null;

/** A agência vê o título (lista, detalhe, histórico)? */
export function agencySeesFinanceEntry(ctx: RequestContext, entry: FinanceEntryRecord): boolean {
  if (!isAgency(ctx)) {
    return false;
  }
  if (entry.direction === FinanceDirection.Payable) {
    return allowsGlobally(ctx, W.FinanceView);
  }
  if (entry.clientId === null) {
    return allowsGlobally(ctx, W.FinanceView) && seesEveryClient(ctx);
  }
  return allows(ctx, W.FinanceReceivables, entry.clientId);
}

/** A agência mexe no título (`finance.manage`; o a receber no cliente alcançado; anonimizado não)? */
export function agencyManagesFinanceEntry(ctx: RequestContext, entry: FinanceEntryRecord): boolean {
  if (!isAgency(ctx) || anonymized(entry)) {
    return false;
  }
  if (entry.direction === FinanceDirection.Payable) {
    return allowsGlobally(ctx, W.FinanceManage);
  }
  return allows(ctx, W.FinanceManage, entry.clientId);
}

/** A agência cobra o título (só o a receber de cliente alcançado, com `finance.receivables`)? */
export function agencyCollectsFinanceEntry(
  ctx: RequestContext,
  entry: FinanceEntryRecord,
): boolean {
  return (
    isAgency(ctx) &&
    entry.direction === FinanceDirection.Receivable &&
    entry.clientId !== null &&
    !anonymized(entry) &&
    allows(ctx, W.FinanceReceivables, entry.clientId)
  );
}

function portalSees(ctx: RequestContext, entry: FinanceEntryRecord): boolean {
  return (
    isClient(ctx) &&
    entry.direction === FinanceDirection.Receivable &&
    entry.clientId !== null &&
    entry.clientVisible &&
    entry.status !== FinanceEntryStatus.Canceled &&
    allows(ctx, W.FinancePortal, entry.clientId)
  );
}

export const financeEntryPolicy = definePolicy({
  viewAny: (ctx) =>
    (isAgency(ctx) &&
      (allowsGlobally(ctx, W.FinanceView) || allowsGlobally(ctx, W.FinanceReceivables))) ||
    (isClient(ctx) && allowsGlobally(ctx, W.FinancePortal)),
  /** A lista "A receber" (o gestor abre nela). */
  viewAnyReceivables: (ctx: RequestContext) =>
    isAgency(ctx) && allowsGlobally(ctx, W.FinanceReceivables),
  /** A lista "A pagar" (só quem vê o financeiro inteiro). */
  viewAnyPayables: (ctx: RequestContext) => isAgency(ctx) && allowsGlobally(ctx, W.FinanceView),
  view: (ctx, entry: FinanceEntryRecord) =>
    agencySeesFinanceEntry(ctx, entry) || portalSees(ctx, entry),
  /** Criar: `finance.manage`; com a direção e o cliente informados, também o alcance dele. */
  create: (
    ctx: RequestContext,
    target?: { direction: FinanceDirection; clientId: number | null },
  ) => {
    if (!isAgency(ctx)) {
      return false;
    }
    if (target === undefined || target.direction === FinanceDirection.Payable) {
      return allowsGlobally(ctx, W.FinanceManage);
    }
    return target.clientId !== null && allows(ctx, W.FinanceManage, target.clientId);
  },
  /** Editar: em aberto ou pago (o cancelado reabre antes). */
  update: (ctx, entry: FinanceEntryRecord) =>
    agencyManagesFinanceEntry(ctx, entry) && entry.status !== FinanceEntryStatus.Canceled,
  delete: (_ctx, _entry: FinanceEntryRecord) => false,
  /** Cancelar: só o em aberto (o pago estorna antes, H.3.1). */
  cancel: (ctx, entry: FinanceEntryRecord) =>
    agencyManagesFinanceEntry(ctx, entry) &&
    FinanceEntryStatus.canTransitionTo(entry.status, FinanceEntryStatus.Canceled),
  reopen: (ctx, entry: FinanceEntryRecord) =>
    agencyManagesFinanceEntry(ctx, entry) && entry.status === FinanceEntryStatus.Canceled,
  /** Registrar recebimento ou pagamento: o título em aberto. */
  registerPayment: (ctx, entry: FinanceEntryRecord) =>
    agencyManagesFinanceEntry(ctx, entry) && entry.status === FinanceEntryStatus.Open,
  /** Ligar a nota, "Nota não exigida" e desfazer: só o a receber. */
  manageInvoice: (ctx, entry: FinanceEntryRecord) =>
    agencyManagesFinanceEntry(ctx, entry) && entry.direction === FinanceDirection.Receivable,
  /** Cobrar (WhatsApp, e-mail, link e Pix) e pausar lembretes: o a receber em aberto. */
  collect: (ctx, entry: FinanceEntryRecord) =>
    agencyCollectsFinanceEntry(ctx, entry) && entry.status === FinanceEntryStatus.Open,
  /** Registrar contato e editar o contato de cobrança: o a receber do cliente alcançado. */
  recordContact: agencyCollectsFinanceEntry,
  /** O histórico (`finance_events`, cobranças) é só da agência. */
  viewHistory: agencySeesFinanceEntry,
  /** Portal: ver o Pix e avisar "Já paguei" no título em aberto. */
  payInPortal: (ctx, entry: FinanceEntryRecord) =>
    portalSees(ctx, entry) && entry.status === FinanceEntryStatus.Open,
});

import { CircleCheck } from 'lucide-react';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import { cn } from '@/components/ui/cn';
import { Badge } from '@/components/ui/display';
import { financeTabHref, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  FINANCE_DISPLAY_STATUS_BADGES,
  FINANCE_MORE_TABS,
  FINANCE_TAB_LABELS,
  FINANCE_UNAVAILABLE,
  type FinancePayableRow,
  type FinanceReceivableRow,
  type FinanceTab,
} from '@/shared/finance-view';
import type { FinanceDisplayStatus } from '@/shared/rules/finance';
import { formatBrl } from '@/shared/rules/money';

/**
 * Peças sem estado das telas do Financeiro (ESPEC-FASES-2-4, H.7 e A.19): as abas (chips roláveis
 * no celular, a atual com `aria-current`; Exportar e Configurações no "Mais"), o selo da situação
 * (texto sempre junto da cor; Vencido em REC RED, Pago em verde com ícone), o valor em
 * `tabular-nums`, os cartões do Resumo e as linhas das listas. Renderizam no servidor.
 */

const CHIP =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';
const CHIP_ON =
  'border-slate-950 bg-slate-950 text-slate-50 dark:border-slate-50 dark:bg-slate-50 dark:text-slate-950';
const CHIP_OFF =
  'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';

export function FinanceTabs({
  tabs,
  current,
}: {
  tabs: readonly FinanceTab[];
  current: FinanceTab | null;
}) {
  if (tabs.length <= 1) {
    return null;
  }
  const main = tabs.filter((tab) => !FINANCE_MORE_TABS.includes(tab));
  const more = tabs.filter((tab) => FINANCE_MORE_TABS.includes(tab));
  return (
    <nav aria-label={T.tabsLabel} className="-mx-4 min-w-0 sm:mx-0" data-testid="finance-tabs">
      <ul className="flex gap-2 overflow-x-auto px-4 pb-1 sm:flex-wrap sm:overflow-visible sm:px-0">
        {main.map((tab) => (
          <li key={tab} className="shrink-0">
            <NextLink
              href={financeTabHref(tab)}
              prefetch={false}
              aria-current={tab === current ? 'page' : undefined}
              className={cn(CHIP, tab === current ? CHIP_ON : CHIP_OFF)}
            >
              {FINANCE_TAB_LABELS[tab]}
            </NextLink>
          </li>
        ))}
        {more.map((tab) => (
          <li key={tab} className="shrink-0">
            <NextLink
              href={financeTabHref(tab)}
              prefetch={false}
              aria-current={tab === current ? 'page' : undefined}
              className={cn(CHIP, tab === current ? CHIP_ON : CHIP_OFF)}
            >
              {FINANCE_TAB_LABELS[tab]}
            </NextLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Situação do título: texto + cor (nunca só cor). */
export function FinanceStatusBadge({
  status,
  label,
}: {
  status: FinanceDisplayStatus;
  label: string;
}) {
  return (
    <Badge
      classes={FINANCE_DISPLAY_STATUS_BADGES[status]}
      className="inline-flex items-center gap-1"
    >
      {status === 'paid' && <CircleCheck aria-hidden="true" size={12} strokeWidth={2} />}
      {label}
    </Badge>
  );
}

/** Valor em reais, alinhado (`tabular-nums`); `null` = "indisponível" (nunca zero). */
export function Money({ cents, className }: { cents: number | null; className?: string }) {
  return (
    <span className={cn('tabular-nums whitespace-nowrap', className)}>
      {cents === null ? FINANCE_UNAVAILABLE : formatBrl(cents)}
    </span>
  );
}

/** Cartão do Resumo: rótulo, valor e detalhe; `tone="rec"` = REC RED com texto (vencidos). */
export function SummaryCard({
  label,
  value,
  detail,
  tone = 'default',
  action,
  testId,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: 'default' | 'rec' | 'muted';
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="card min-w-0 p-4" data-testid={testId}>
      <p className="eyebrow text-xs font-medium tracking-wide text-slate-600 uppercase dark:text-slate-300">
        {label}
      </p>
      <p
        className={cn(
          'mt-1 font-semibold tabular-nums [overflow-wrap:anywhere]',
          tone === 'rec'
            ? 'text-2xl text-brand-700 dark:text-brand-300'
            : tone === 'muted'
              ? 'text-base font-medium text-slate-600 dark:text-slate-300'
              : 'text-2xl text-slate-950 dark:text-slate-50',
        )}
      >
        {value}
      </p>
      {detail !== undefined && (
        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{detail}</p>
      )}
      {action !== undefined && <div className="mt-3">{action}</div>}
    </div>
  );
}

/** Uma seção em cartão, com título (h2) e o conteúdo. */
export function FinanceSection({
  id,
  title,
  subtitle,
  actions,
  children,
  testId,
  className,
}: {
  id: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <section
      className={cn('card min-w-0 p-4', className)}
      aria-labelledby={id}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={id} className="text-base font-semibold tracking-tight">
          {title}
        </h2>
        {actions}
      </div>
      {subtitle !== undefined && (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{subtitle}</p>
      )}
      <div className="mt-3 min-w-0">{children}</div>
    </section>
  );
}

const ROW =
  'flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-900';

/**
 * Linha do A receber: cliente, descrição, vencimento (com o atraso em REC RED e texto), saldo e
 * situação; as ações (Cobrar, Registrar recebimento) vêm de quem chama.
 */
export function ReceivableItem({
  row,
  href,
  actions,
}: {
  row: FinanceReceivableRow;
  href: string;
  actions?: ReactNode;
}) {
  const late = row.overdueLabel !== null;
  return (
    <div className={ROW} data-testid="receivable-row">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <NextLink
          href={href}
          prefetch={false}
          className="min-w-0 flex-1 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
        >
          <span className="block text-sm font-medium text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
            {row.clientName}
          </span>
          <span className="block text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
            {row.description}
            {row.installment !== null ? ` · ${row.installment}` : ''}
          </span>
          <span className="mt-0.5 block text-xs text-slate-600 dark:text-slate-300">
            {row.code !== null && <span className="font-mono">{row.code} · </span>}
            Vence {row.dueLabel}
            {late && (
              <span className="font-medium text-brand-700 dark:text-brand-300">
                {' '}
                · venceu {row.overdueLabel}
              </span>
            )}
          </span>
        </NextLink>
        <span className="flex shrink-0 flex-col items-end gap-1 text-right">
          <Money
            cents={row.balanceCents > 0 ? row.balanceCents : row.amountCents}
            className="text-sm font-semibold"
          />
          <FinanceStatusBadge status={row.displayStatus} label={row.statusLabel} />
        </span>
      </div>
      {actions !== undefined && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

/** Linha do A pagar: favorecido (ou categoria), descrição, vencimento, valor e situação. */
export function PayableItem({ row, href }: { row: FinancePayableRow; href: string }) {
  return (
    <NextLink
      href={href}
      prefetch={false}
      className={cn(
        ROW,
        'hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800',
      )}
      data-testid="payable-row"
    >
      <span className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
            {row.counterpartyName ?? row.categoryName}
          </span>
          <span className="block text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
            {row.description}
          </span>
          <span className="mt-0.5 block text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
            Vence {row.dueLabel} · {row.categoryName}
            {row.clientName !== null ? ` · ${row.clientName}` : ''}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1 text-right">
          <Money cents={row.amountCents - row.paidCents} className="text-sm font-semibold" />
          <FinanceStatusBadge status={row.displayStatus} label={row.statusLabel} />
        </span>
      </span>
    </NextLink>
  );
}

/** Lista de definições (rótulo e valor) dos detalhes. */
export function DetailList({
  items,
}: {
  items: ReadonlyArray<{ label: string; value: ReactNode } | null | false>;
}) {
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items.map((item) =>
        item ? (
          <div key={item.label} className="min-w-0">
            <dt className="text-xs text-slate-600 dark:text-slate-300">{item.label}</dt>
            <dd className="mt-0.5 font-medium text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
              {item.value}
            </dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

import NextLink from 'next/link';
import type { FinanceFormState } from '@/app/_actions/finance';
import { LinkButton } from '@/components/ui/button';
import { Badge } from '@/components/ui/display';
import type { ClientFinanceSectionData } from '@/server/modules/finance/pages';
import {
  entriesCountText,
  FINANCE_SCREEN_ROUTES,
  FINANCE_SCREEN_TEXT as T,
} from '@/shared/finance-screens';
import { FINANCE_MESSAGES, FINANCE_ROUTES } from '@/shared/finance-view';
import { ChargeProfileForm } from './finance-forms';
import { Money } from './finance-ui';
import { ReceivableList } from './receivable-list';

/**
 * Seção **Financeiro** da página do cliente (ESPEC-FASES-2-4, H.7 e A.18): o cartão "A receber deste
 * cliente" (em aberto, vencidos em REC RED com texto, próximo vencimento), os fees, os títulos mais
 * urgentes com **Cobrar** e o contato de cobrança. **Novo fee mensal** e **Novo a receber** para quem
 * lança (`finance.manage`); o gestor vinculado vê os fees só para leitura e edita o contato.
 */
export function ClientFinanceSection({
  data,
  saveContact,
}: {
  data: ClientFinanceSectionData;
  /** `salvarContatoDeCobranca` já ligado ao cliente (a página liga). */
  saveContact: (state: FinanceFormState, formData: FormData) => Promise<FinanceFormState>;
}) {
  const { card } = data;
  return (
    <section
      id="financeiro"
      className="card min-w-0 scroll-mt-24 p-4 lg:col-span-3"
      aria-labelledby="financeiro-titulo"
      data-testid="client-finance"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="financeiro-titulo" className="text-base font-semibold tracking-tight">
          {T.clientSectionTitle}
        </h2>
        {card.canManage && (
          <div className="flex flex-wrap gap-2">
            <LinkButton
              href={FINANCE_SCREEN_ROUTES.feeNew(card.clientUlid)}
              prefetch={false}
              className="min-h-11 px-3 text-sm"
            >
              {T.newFee}
            </LinkButton>
            <LinkButton
              href={FINANCE_ROUTES.newEntry('receivable', card.clientUlid)}
              prefetch={false}
              variant="secondary"
              className="min-h-11 px-3 text-sm"
            >
              {T.newReceivable}
            </LinkButton>
          </div>
        )}
      </div>

      <h3 className="mt-4 text-sm font-semibold">{T.clientCardTitle}</h3>
      <dl className="mt-2 grid grid-cols-1 gap-3 text-sm min-[420px]:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-xs text-slate-600 dark:text-slate-300">{T.clientOpen}</dt>
          <dd className="font-semibold">
            <Money cents={card.open.amountCents} /> · {entriesCountText(card.open.count)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-slate-600 dark:text-slate-300">{T.clientOverdue}</dt>
          <dd
            className={
              card.overdue.count > 0
                ? 'font-semibold text-brand-700 dark:text-brand-300'
                : 'font-semibold'
            }
          >
            <Money cents={card.overdue.amountCents} /> · {entriesCountText(card.overdue.count)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-slate-600 dark:text-slate-300">{T.clientNextDue}</dt>
          <dd className="font-semibold">
            {card.nextDue === null ? (
              T.clientNoNextDue
            ) : (
              <>
                {card.nextDue.dueLabel} · <Money cents={card.nextDue.balanceCents} />
              </>
            )}
          </dd>
        </div>
      </dl>

      <h3 className="mt-5 text-sm font-semibold">{T.clientFees}</h3>
      {card.recurrences.length === 0 ? (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{T.clientNoFees}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {card.recurrences.map((fee) => (
            <li
              key={fee.ulid}
              className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]"
            >
              {card.canManage ? (
                <NextLink
                  href={FINANCE_ROUTES.fee(fee.ulid)}
                  prefetch={false}
                  className="font-medium underline underline-offset-2"
                >
                  {fee.description}
                </NextLink>
              ) : (
                <span className="font-medium">{fee.description}</span>
              )}
              <span>
                · <Money cents={fee.currentAmountCents} /> · {fee.dueDayLabel}
              </span>
              <Badge>{fee.statusLabel}</Badge>
              {fee.adjustmentLabel !== null && (
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {fee.adjustmentLabel}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{T.clientEntries}</h3>
        <NextLink
          href={FINANCE_SCREEN_ROUTES.receivables({ cliente: card.clientUlid })}
          prefetch={false}
          className="text-sm font-medium underline underline-offset-2"
        >
          {T.seeReceivablesOfClient}
        </NextLink>
      </div>
      {card.entries.length === 0 ? (
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{T.clientNoEntries}</p>
      ) : (
        <div className="mt-2">
          <ReceivableList
            rows={card.entries}
            testId="client-finance-entries"
            canEditContact={false}
          />
        </div>
      )}

      <h3 className="mt-5 text-sm font-semibold">{T.chargeContactTitle}</h3>
      {!card.hasChargeContact && (
        <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
          {FINANCE_MESSAGES.noChargeContact}
        </p>
      )}
      {data.canEditContact ? (
        <div className="mt-3">
          <ChargeProfileForm action={saveContact} initial={data.profile} />
        </div>
      ) : (
        card.contact !== null && (
          <p className="mt-1 text-sm [overflow-wrap:anywhere]">
            {[card.contact.name, card.contact.email, card.contact.phone]
              .filter((value) => (value ?? '') !== '')
              .join(' · ')}
          </p>
        )
      )}
    </section>
  );
}

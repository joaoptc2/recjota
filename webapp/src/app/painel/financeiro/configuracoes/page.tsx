import type { Metadata } from 'next';
import {
  arquivarCategoria,
  arquivarConta,
  cadastrarCategoria,
  cadastrarConta,
  renomearCategoria,
  salvarChavePix,
  salvarConta,
  salvarImposto,
  salvarLembretes,
} from '@/app/_actions/finance';
import { ActionButton } from '@/components/feedback/page-feedback';
import {
  AccountForm,
  CategoryForm,
  PixForm,
  RemindersForm,
  RenameCategoryDialog,
  TaxForm,
} from '@/components/finance/finance-forms';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money } from '@/components/finance/finance-ui';
import { Badge } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import {
  assertWholeFinance,
  financeNotice,
  loadFinanceSettingsPage,
} from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FinanceCategoryKind } from '@/shared/enums/finance-category-kind';
import {
  FINANCE_SCREEN_TEXT as T,
  taxRateMissingText,
  taxSummaryText,
} from '@/shared/finance-screens';
import { agencyToday } from '@/shared/rules/agency-time';
import { FINANCE_REMINDER_OFFSET_LABELS, isFinanceReminderOffset } from '@/shared/rules/finance';
import { bpsToInput, centsToInput } from '@/shared/rules/money';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Configurações',
  );
}

/**
 * `/painel/financeiro/configuracoes` (ESPEC-FASES-2-4, H.2.1 e H.7; "Configurações › Financeiro"):
 * contas (com saldo inicial, cartão com fechamento e vencimento), categorias, chave Pix (só o
 * owner, com senha), imposto e lembretes (só o owner). O admin vê a chave mascarada e os valores;
 * o gestor → 403.
 *
 * Fase 5 (ESPEC-FASE-5, D-D6 a D-D10): o imposto tem regime (Simples Nacional por padrão, o
 * imposto aparece como DAS) e a alíquota pode ficar em branco ("não informada", com o próximo
 * passo); a primeira conta da base já vem preenchida com o Sicoob.
 */
export default async function FinanceSettingsPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const page = await withPageErrors(() => loadFinanceSettingsPage(ctx));
  const notice = await financeNotice(ctx, query);
  const { access, balances, categories, settings, accountsRaw, firstAccountDefaults } = page;
  const today = agencyToday(new Date());
  const byKind = FinanceCategoryKind.values
    .map((kind) => ({ kind, items: categories.filter((category) => category.kind === kind) }))
    .filter((group) => group.items.length > 0);

  return (
    <FinanceFrame
      tabs={access.tabs}
      current="configuracoes"
      notice={notice}
      subtitle={T.settingsTitle}
    >
      <FinanceSection id="contas" title={T.accountsTitle} testId="settings-accounts">
        {balances.accounts.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{T.accountsEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {balances.accounts.map((account) => {
              const raw = accountsRaw.find((row) => row.ulid === account.ulid);
              return (
                <li
                  key={account.ulid}
                  className="min-w-0 rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="block text-sm font-medium">
                        {account.name} {account.archived && <Badge>{T.archived}</Badge>}
                      </span>
                      <span className="block text-xs text-slate-600 dark:text-slate-300">
                        {account.kindLabel}
                        {account.isBusiness ? '' : ' · não é da empresa'}
                      </span>
                    </span>
                    {account.kind !== 'card' && (
                      <Money cents={account.balanceCents} className="text-sm font-semibold" />
                    )}
                  </div>
                  {access.canManage && !account.archived && raw !== undefined && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <details className="w-full">
                        <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
                          Editar conta
                        </summary>
                        <AccountForm
                          action={salvarConta.bind(null, account.ulid)}
                          today={today}
                          testId={`account-edit-${account.ulid}`}
                          initial={{
                            lockVersion: account.lockVersion,
                            name: account.name,
                            kind: account.kind,
                            isBusiness: account.isBusiness,
                            bankName: raw.bankName ?? '',
                            openingBalance:
                              raw.openingBalanceCents === null
                                ? ''
                                : centsToInput(Number(raw.openingBalanceCents)),
                            openingBalanceOn: raw.openingBalanceOn ?? '',
                            cardClosingDay:
                              raw.cardClosingDay === null ? '' : String(raw.cardClosingDay),
                            cardDueDay: raw.cardDueDay === null ? '' : String(raw.cardDueDay),
                          }}
                        />
                      </details>
                      <ActionButton
                        action={arquivarConta.bind(null, account.ulid, account.lockVersion)}
                        confirm={`${T.archiveAccount}? ${account.name}`}
                        confirmLabel={T.archiveAccount}
                        variant="ghost"
                        className="min-h-11 px-3 text-sm"
                      >
                        {T.archiveAccount}
                      </ActionButton>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {access.canManage && (
          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
            <h3 className="mb-3 text-sm font-semibold">{T.registerAccount}</h3>
            {firstAccountDefaults !== null && (
              <p
                className="mb-3 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200"
                data-testid="first-account-hint"
              >
                {T.firstAccountHint}
              </p>
            )}
            <AccountForm
              action={cadastrarConta}
              initial={null}
              today={today}
              suggested={firstAccountDefaults}
            />
          </div>
        )}
      </FinanceSection>

      <FinanceSection id="categorias" title={T.categoriesTitle} testId="settings-categories">
        <div className="flex flex-col gap-4">
          {byKind.map((group) => (
            <div key={group.kind} className="min-w-0">
              <h3 className="text-sm font-semibold">{FinanceCategoryKind.label(group.kind)}</h3>
              <ul className="mt-1 flex flex-col gap-1">
                {group.items.map((category) => (
                  <li
                    key={category.ulid}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {category.name}
                      {category.isSystem && (
                        <span className="ml-1 text-xs text-slate-600 dark:text-slate-300">
                          ({T.systemCategory})
                        </span>
                      )}
                      {category.archived && <Badge className="ml-1">{T.archived}</Badge>}
                    </span>
                    {access.canManage && !category.archived && (
                      <span className="flex flex-wrap gap-1">
                        <RenameCategoryDialog
                          action={renomearCategoria.bind(null, category.ulid)}
                          name={category.name}
                        />
                        {!category.isSystem && (
                          <ActionButton
                            action={arquivarCategoria.bind(null, category.ulid)}
                            variant="ghost"
                            className="min-h-11 px-3 text-sm"
                          >
                            {T.archiveCategory}
                          </ActionButton>
                        )}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        {access.canManage && (
          <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-700">
            <CategoryForm action={cadastrarCategoria} />
          </div>
        )}
      </FinanceSection>

      <FinanceSection id="pix" title={T.pixTitle} testId="settings-pix">
        {settings.pix === null ? (
          <p className="text-sm text-slate-700 dark:text-slate-200">{T.pixNone}</p>
        ) : (
          <p className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
            {settings.pix.keyTypeLabel}:{' '}
            <span className="font-mono">
              {settings.canManage ? settings.pix.keyFormatted : settings.pix.keyMasked}
            </span>{' '}
            · {settings.pix.merchantName} · {settings.pix.merchantCity}
          </p>
        )}
        {settings.canManage ? (
          <div className="mt-4">
            <PixForm action={salvarChavePix} current={settings.pix} />
          </div>
        ) : (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{T.pixOnlyOwner}</p>
        )}
      </FinanceSection>

      <FinanceSection id="imposto" title={T.taxTitle} testId="settings-tax">
        {settings.canManage ? (
          <>
            {settings.tax.effectiveRateBps === null && (
              <p
                className="mb-4 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200"
                data-testid="tax-rate-missing"
              >
                {taxRateMissingText(settings.tax.regime)}
              </p>
            )}
            <TaxForm
              action={salvarImposto}
              regime={settings.tax.regime}
              rate={
                settings.tax.effectiveRateBps === null
                  ? ''
                  : bpsToInput(settings.tax.effectiveRateBps)
              }
              dasDay={String(settings.tax.dasDueDay)}
            />
          </>
        ) : (
          <div className="flex flex-col gap-2" data-testid="tax-summary">
            <p className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
              {taxSummaryText(settings.tax)}
            </p>
            <p className="text-sm text-slate-600 dark:text-slate-300">{T.taxOnlyOwner}</p>
          </div>
        )}
      </FinanceSection>

      <FinanceSection id="lembretes" title={T.remindersTitle} testId="settings-reminders">
        {settings.canManage ? (
          <RemindersForm
            action={salvarLembretes}
            enabled={settings.reminders.enabled}
            offsets={settings.reminders.offsets}
          />
        ) : (
          <p className="text-sm text-slate-700 dark:text-slate-200">
            {settings.reminders.enabled
              ? settings.reminders.offsets
                  .filter(isFinanceReminderOffset)
                  .map((offset) => FINANCE_REMINDER_OFFSET_LABELS[offset])
                  .join(' · ')
              : 'Lembretes desligados.'}
          </p>
        )}
      </FinanceSection>
    </FinanceFrame>
  );
}

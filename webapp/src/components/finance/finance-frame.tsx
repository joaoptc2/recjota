import type { ReactNode } from 'react';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import type { FinanceTab } from '@/shared/finance-view';
import { FinanceTabs } from './finance-ui';

/**
 * Moldura das telas do Financeiro (ESPEC-FASES-2-4, H.7): o cabeçalho, as abas (`FinanceTabs`;
 * o gestor, que só vê A receber, fica sem abas) e o aviso do topo (retorno de um
 * redirecionamento ou de uma ação), que recebe o foco.
 */
export function FinanceFrame({
  tabs,
  current,
  title = T.title,
  subtitle,
  actions,
  notice,
  children,
}: {
  tabs: readonly FinanceTab[];
  current: FinanceTab | null;
  title?: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  notice?: string | null;
  children: ReactNode;
}) {
  return (
    <>
      <PageHeader
        title={title}
        subtitle={subtitle ?? (tabs.length > 1 ? T.subtitle : T.managerSubtitle)}
        actions={actions}
      />
      <div className="mt-4 flex min-w-0 flex-col gap-4 lg:mt-6">
        <FinanceTabs tabs={tabs} current={current} />
        <PageFeedbackProvider initial={notice ?? null} consumeUrlNotice>
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}

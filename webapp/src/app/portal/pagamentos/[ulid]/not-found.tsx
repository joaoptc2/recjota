import type { Metadata } from 'next';
import { LinkButton } from '@/components/ui/button';
import { PAYMENT_SCREEN_TEXT as T } from '@/shared/finance-payment-screens';
import { FINANCE_ROUTES } from '@/shared/finance-view';

export const metadata: Metadata = { title: T.portalNotFoundTitle };

/**
 * 404 do pagamento no portal, dentro da casca do portal: o endereço não existe ou está incompleto
 * (o de outro cliente, oculto ou cancelado dá 403 pela policy). O texto diz o que fazer, sem tela
 * técnica.
 */
export default function PortalPaymentNotFound() {
  return (
    <div role="alert" className="card p-5" data-testid="portal-payment-not-found">
      <p className="text-xs text-slate-600 dark:text-slate-400">Erro 404</p>
      <h1 className="mt-1 text-xl font-semibold tracking-tight">{T.portalNotFoundTitle}</h1>
      <p className="mt-1 text-slate-700 dark:text-slate-300">{T.portalNotFound}</p>
      <h2 className="mt-6 text-base font-semibold">O que fazer</h2>
      <p className="mt-2">{T.portalNotFoundTodo}</p>
      <LinkButton href={FINANCE_ROUTES.portalList()} className="mt-4">
        {T.portalListLink}
      </LinkButton>
    </div>
  );
}

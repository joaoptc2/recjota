import type { Metadata } from 'next';
import Link from 'next/link';
import { cache } from 'react';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getPortalMaterialRequests } from '@/server/modules/material-requests/queries';
import { requireClientContext } from '@/server/modules/shell/guards';

const TITLE = 'Pedidos';

/** Uma leitura por requisição (título da aba e página). */
const load = cache(async () => {
  const ctx = await requireClientContext();
  return getPortalMaterialRequests(ctx);
});

/** Título da aba: "Pedidos — {cliente}" (modelo do layout), ou o do 403 sem `briefs.view` (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  return titleOrHttpInterrupt(load, () => TITLE);
}

/**
 * `/portal/pedidos` — pedidos de material (ESPEC-FASE-5, FA.5; trilha A2): os abertos primeiro, com
 * o que falta e o prazo; concluídos e cancelados ficam 60 dias. Sem pedido, o estado vazio diz o
 * que acontece depois. Nada técnico aparece aqui.
 */
export default async function PortalMaterialRequestsPage() {
  const page = await withPageErrors(load);

  return (
    <>
      <PageHeader
        variant="portal"
        title={TITLE}
        subtitle="Fotos, logo e textos que a agência pediu"
      />
      {page.rows.length === 0 ? (
        <Card className="mt-5" data-testid="portal-materials-empty">
          <EmptyState title="Nenhum pedido agora">
            Nenhum pedido de material agora. Quando a agência pedir fotos ou textos, eles aparecem
            aqui.
          </EmptyState>
        </Card>
      ) : (
        <ul className="mt-5 grid grid-cols-1 gap-3" data-testid="portal-materials">
          {page.rows.map((row) => (
            <li key={row.ulid} data-material-request={row.ulid} className="min-w-0">
              <Link
                href={row.href}
                prefetch={false}
                className="card block min-w-0 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800/60"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="min-w-0 text-base font-semibold [overflow-wrap:anywhere]">
                    {row.title}
                  </h2>
                  <Badge classes={row.statusClasses} className="shrink-0">
                    {row.statusLabel}
                  </Badge>
                </div>
                {page.showsClient && (
                  <p className="mt-0.5 text-xs font-medium text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                    {row.clientName}
                  </p>
                )}
                <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
                  {row.progressLabel}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

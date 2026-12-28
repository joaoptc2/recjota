import { handleClientExport } from '@/server/modules/lgpd/export-request';
import { CLIENT_ROUTES } from '@/shared/panel-notices';

/** Exportação LGPD do cliente em .zip (a rota `clients.export` do Laravel): só delega (ARQUITETURA §30). */
export async function POST(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handleClientExport(request, ulid);
}

/**
 * Aberta pela barra de endereços (ou por um link salvo): volta para a página do cliente, onde fica
 * o botão — no Laravel, o 405 em inglês do framework (TELAS-403). Nada é exportado por GET.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return new Response(null, {
    status: 303,
    headers: { Location: CLIENT_ROUTES.show(ulid), 'Cache-Control': 'no-store' },
  });
}

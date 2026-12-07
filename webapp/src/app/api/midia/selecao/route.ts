import { mediaPickerRequest } from '@/server/modules/media/picker';

/**
 * Biblioteca em modo seleção do composer (JSON): `GET
 * /api/midia/selecao?cliente=<ulid>&busca=&tipo=&pagina=&ids=`. Só leitura;
 * regras em `mediaPickerRequest` (sessão, `view` no cliente, `media.view`).
 */
export async function GET(request: Request) {
  const result = await mediaPickerRequest(request);
  return Response.json(result, {
    status: result.ok ? 200 : result.status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

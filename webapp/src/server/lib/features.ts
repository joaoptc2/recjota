import 'server-only';
import { INSTAGRAM_MODE_TEXT } from '@/shared/rules/instagram-mode';
import { getEnv } from './env';
import { standaloneErrorResponse } from './standalone-page';

/**
 * Publicação automática no Instagram ligada neste servidor (`INSTAGRAM_ENABLED`, padrão
 * desligada; Fase 1, ARQUITETURA §34)? Desligada, o sistema é um organizador: as rotinas do
 * Instagram não são registradas, os jobs de publicação que sobraram na fila são recusados, a
 * página do post só oferece "Marcar como publicado" e o painel troca os blocos do Instagram por
 * "Para publicar hoje" e "Atrasados". Lida a cada chamada (o `getEnv()` guarda o valor): os testes
 * trocam com `vi.stubEnv` + `resetEnvCache()`.
 */
export function instagramEnabled(): boolean {
  return getEnv().INSTAGRAM_ENABLED;
}

/** Linha do log de quem recusa trabalho do Instagram com a flag desligada. */
export const INSTAGRAM_DISABLED_LOG =
  'Publicação automática desligada (INSTAGRAM_ENABLED=false): nada foi enviado ao Instagram e o post ficou como estava. Para publicar pelo sistema, ligue INSTAGRAM_ENABLED com um app da Meta aprovado.';

/**
 * Resultado e linha do log das rotinas do Instagram (renovar tokens, despachar e coletar métricas,
 * relatório mensal) que saem da fila com a flag desligada: um job vencido durante o deploy (o
 * worker processa antes de o `syncSchedulers` tirar a rotina do Redis) ou enfileirado antes dele.
 */
export const INSTAGRAM_ROUTINE_DISABLED_LOG =
  'Publicação automática desligada (INSTAGRAM_ENABLED=false): esta rotina do Instagram não rodou (nada foi enviado ao Instagram nem enfileirado). Para voltar a renovar tokens, coletar métricas e enviar o relatório mensal, ligue INSTAGRAM_ENABLED com um app da Meta aprovado.';

/**
 * Resposta das rotas do Instagram com a flag desligada (Fase 1, ARQUITETURA §34): o retorno do
 * OAuth (`/api/oauth/instagram/callback`), o "Conectar Instagram"
 * (`/painel/integracoes/instagram/conectar/<cliente>`) e o webhook (`/api/webhooks/instagram`)
 * respondem 404, como se não existissem — nada é lido, gravado nem enfileirado. As duas
 * primeiras são abertas no navegador: a página de erro própria, com o que fazer; o webhook (a
 * Meta chamando) recebe só o texto.
 */
export async function instagramRouteDisabled(kind: 'page' | 'webhook'): Promise<Response> {
  if (kind === 'webhook') {
    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=UTF-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return standaloneErrorResponse({
    status: 404,
    heading: INSTAGRAM_MODE_TEXT.routeOffTitle,
    message: INSTAGRAM_MODE_TEXT.routeOffHappened,
    todo: INSTAGRAM_MODE_TEXT.routeOffTodo,
    action: { href: '/painel/clientes', label: 'Ir para Clientes' },
  });
}

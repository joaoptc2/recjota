import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { clientHasRetainedFinance } from '@/server/modules/finance/lgpd';
import { countSignedContracts } from './records';

/**
 * Para a tela LGPD (Fase 3, C-D6; passo C9): quantos contratos assinados o cliente tem, para o aviso
 * e a caixa "Já baixei os PDFs assinados". `0` para quem não pode excluir o cliente (só o
 * proprietário vê o formulário) e para o cliente que não existe (a página já respondeu 404).
 */
export async function signedContractsForErase(
  ctx: RequestContext,
  clientUlid: string,
): Promise<number> {
  const [client] = await getDb()
    .select({ id: clients.id, ulid: clients.ulid, deletedAt: clients.deletedAt })
    .from(clients)
    .where(eq(clients.ulid, clientUlid.toUpperCase()))
    .limit(1);
  if (client === undefined || !can(ctx, clientPolicy, 'delete', client)) {
    return 0;
  }
  return countSignedContracts(client.id);
}

/**
 * Para a tela LGPD (Fase 4, ESPEC H.9; passo F4-9): o cliente tem recebimento ou nota fiscal que
 * fica guardado sem o nome na exclusão? Mostra o aviso da retenção fiscal. `false` para quem não pode
 * excluir o cliente e para o cliente que não existe.
 */
export async function retainedFinanceForErase(
  ctx: RequestContext,
  clientUlid: string,
): Promise<boolean> {
  const [client] = await getDb()
    .select({ id: clients.id, ulid: clients.ulid, deletedAt: clients.deletedAt })
    .from(clients)
    .where(eq(clients.ulid, clientUlid.toUpperCase()))
    .limit(1);
  if (client === undefined || !can(ctx, clientPolicy, 'delete', client)) {
    return false;
  }
  return clientHasRetainedFinance(getDb(), client.id);
}

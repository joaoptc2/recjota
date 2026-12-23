import 'server-only';
import { auditModelChange } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { parseInput } from '@/server/lib/validation';
import { type ClientFormData, clientFormSchema } from '@/shared/schemas/clients';
import type { ClientRow } from '../queries';
import { withPrimaryColor } from '../rules';

/**
 * Cadastra um cliente. O Laravel não tem esta tela (CLIENTES-186); ela
 * existe no webapp por decisão registrada em docs/ARQUITETURA.md ("Fase B —
 * clientes e usuários"):
 * - autoriza `create` na ClientPolicy (`clients.create`: owner e admin);
 * - grava `created_by` e a cor em `brand_colors.primary` (maiúsculas);
 * - não cria `client_settings` (a linha continua opcional, CLIENTES-015: a
 *   página mostra os padrões e "Editar configuração" a cria);
 * - audita `created` com as colunas auditáveis do Client (CLIENTES-010).
 */
export async function createClient(ctx: RequestContext, input: unknown): Promise<ClientRow> {
  assertCan(ctx, clientPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(clientFormSchema, input);
  return withTransaction((tx) => insertClientRow(tx, data, actor.id, ctx));
}

/**
 * A gravação do cliente, na transação de quem chama (ESPEC-FASES-2-4, G.5.2: extraída daqui para
 * o `convertLeadToClient` criar o cliente na mesma transação que leva os orçamentos do contato).
 * Não autoriza: quem chama já conferiu `clientPolicy.create`. Grava `created_by`, a cor em
 * `brand_colors.primary` e a auditoria `created` do Client (com `causer`, o contexto de quem agiu).
 */
export async function insertClientRow(
  tx: DbOrTx,
  data: ClientFormData,
  actorId: number,
  causer: RequestContext | number = actorId,
): Promise<ClientRow> {
  const [created] = await tx
    .insert(clients)
    .values({
      name: data.name,
      legalName: data.legalName,
      document: data.document,
      timezone: data.timezone,
      contractStart: data.contractStart,
      status: data.status,
      notes: data.notes,
      brandColors: withPrimaryColor(null, data.primaryColor),
      createdBy: actorId,
    })
    .returning();
  if (created === undefined) {
    throw new Error('Não foi possível gravar o cliente.');
  }
  await auditModelChange(
    { model: 'Client', event: 'created', subjectId: created.id, after: created, causer },
    tx,
  );
  return created;
}

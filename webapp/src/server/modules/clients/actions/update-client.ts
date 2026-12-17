import 'server-only';
import { eq } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { clientFormSchema } from '@/shared/schemas/clients';
import { type ClientRow, findClientByUlid } from '../queries';
import { CLIENT_MESSAGES, withPrimaryColor } from '../rules';

/**
 * Edita os dados do cliente (tela nova, CLIENTES-186): carrega por ULID sem
 * escopo (excluído → 404), autoriza `update` (`clients.update` no cliente:
 * owner, admin e gestor vinculado; 403 para cliente alheio), troca só a cor
 * primária em `brand_colors` (outras chaves ficam) e audita `updated` com
 * antes/depois só do que mudou (CLIENTES-010, CLIENTES-247).
 */
export async function updateClient(
  ctx: RequestContext,
  clientUlid: string,
  input: unknown,
): Promise<{ client: ClientRow; message: string }> {
  return withTransaction(async (tx) => {
    const before = await findClientByUlid(clientUlid, tx);
    assertCan(ctx, clientPolicy, 'update', before);
    const data = parseInput(clientFormSchema, input);
    const [after] = await tx
      .update(clients)
      .set({
        name: data.name,
        legalName: data.legalName,
        document: data.document,
        timezone: data.timezone,
        contractStart: data.contractStart,
        status: data.status,
        notes: data.notes,
        brandColors: withPrimaryColor(before.brandColors, data.primaryColor),
      })
      .where(eq(clients.id, before.id))
      .returning();
    if (after === undefined) {
      throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
    }
    await auditModelChange(
      { model: 'Client', event: 'updated', subjectId: after.id, before, after, causer: ctx },
      tx,
    );
    return { client: after, message: CLIENT_MESSAGES.clientUpdated };
  });
}

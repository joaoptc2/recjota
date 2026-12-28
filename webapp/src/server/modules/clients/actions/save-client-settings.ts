import 'server-only';
import { eq } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { clientSettingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clientSettings } from '@/server/db/schema';
import { parseInput } from '@/server/lib/validation';
import { clientSettingsFormSchema } from '@/shared/schemas/clients';
import { findClientByUlid } from '../queries';
import { CLIENT_MESSAGES } from '../rules';

export type ClientSettingsRow = typeof clientSettings.$inferSelect;

/**
 * Grava a configuração de aprovação do cliente (tela nova, CLIENTES-186):
 * - ClientSettingPolicy: `update` no cliente da linha (`clients.update`) e,
 *   se a linha ainda não existe, também `create` (CLIENTES-118);
 * - cria a linha na primeira gravação (ela continua opcional até alguém
 *   salvar, CLIENTES-015) ou atualiza a existente, numa transação travada
 *   pela linha do cliente;
 * - `min_approvals` e `notify_channels` não estão no formulário: nenhum
 *   fluxo os consulta (CLIENTES-020); ficam como estão (padrão 1 / nulo);
 * - audita `created`/`updated` com as colunas do ClientSetting (CLIENTES-014).
 */
export async function saveClientSettings(
  ctx: RequestContext,
  clientUlid: string,
  input: unknown,
): Promise<{ settings: ClientSettingsRow; message: string }> {
  return withTransaction(async (tx) => {
    const client = await findClientByUlid(clientUlid, tx);
    assertCan(ctx, clientSettingPolicy, 'update', { clientId: client.id });
    const [existing] = await tx
      .select()
      .from(clientSettings)
      .where(eq(clientSettings.clientId, client.id))
      .for('update')
      .limit(1);
    if (existing === undefined) {
      assertCan(ctx, clientSettingPolicy, 'create');
    }
    const data = parseInput(clientSettingsFormSchema, input);
    const values = {
      approvalRequired: data.approvalRequired,
      internalReviewRequired: data.internalReviewRequired,
      approvalDeadlineHours: data.approvalDeadlineHours,
      autoPublishOnApproval: data.autoPublishOnApproval,
      brandGuidelines: data.brandGuidelines,
    };
    const [saved] =
      existing === undefined
        ? await tx
            .insert(clientSettings)
            .values({ clientId: client.id, ...values })
            .onConflictDoUpdate({ target: clientSettings.clientId, set: values })
            .returning()
        : await tx
            .update(clientSettings)
            .set(values)
            .where(eq(clientSettings.id, existing.id))
            .returning();
    if (saved === undefined) {
      throw new Error('Não foi possível gravar a configuração do cliente.');
    }
    await auditModelChange(
      {
        model: 'ClientSetting',
        event: existing === undefined ? 'created' : 'updated',
        subjectId: saved.id,
        before: existing ?? null,
        after: saved,
        causer: ctx,
      },
      tx,
    );
    return { settings: saved, message: CLIENT_MESSAGES.settingsSaved };
  });
}

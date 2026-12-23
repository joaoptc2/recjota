import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { financeClientProfilePolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { financeClientProfiles } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { FinanceEventEntity, FinanceEventType } from '@/shared/enums';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { financeClientProfileSchema } from '@/shared/schemas/finance';
import { financeActor, recordFinanceEvent } from './events';

/**
 * Contato de cobrança do cliente (ESPEC-FASES-2-4, H.3.2 e H.5; passo F4-3): **Editar contato de
 * cobrança**. Uma linha por cliente (`client_id` único), criada ou atualizada pelo mesmo caso de
 * uso (`INSERT … ON CONFLICT (client_id) DO UPDATE`). Autoriza `financeClientProfilePolicy`
 * (`finance.receivables` no cliente: owner, admin e o gestor vinculado). E-mail em minúsculas e
 * telefone só com dígitos e DDI (o Zod normaliza com `normalizeWhatsAppPhone`).
 *
 * O histórico (`finance_events`) registra só que o perfil mudou e os interruptores (lembretes,
 * recibo): nunca o e-mail, o telefone ou o nome do contato (H.3.2).
 */

export type FinanceClientProfileRow = typeof financeClientProfiles.$inferSelect;

export async function upsertClientFinanceProfile(
  ctx: RequestContext,
  input: unknown,
): Promise<{ profile: FinanceClientProfileRow; message: string }> {
  const data = parseInput(financeClientProfileSchema, input);
  let client: Awaited<ReturnType<typeof findClientByUlid>>;
  try {
    client = await findClientByUlid(data.clientUlid);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field('clientUlid', FINANCE_CORE_MESSAGES.clientNotFound);
    }
    throw error;
  }
  assertCan(ctx, financeClientProfilePolicy, 'create', { clientId: client.id });
  const profile = await withTransaction(async (tx) => {
    const values = {
      contactName: data.contactName,
      contactEmail: data.contactEmail,
      contactPhone: data.contactPhone,
      remindersEnabled: data.remindersEnabled,
      receiptEmailEnabled: data.receiptEmailEnabled,
    };
    const [row] = await tx
      .insert(financeClientProfiles)
      .values({ clientId: client.id, ...values })
      .onConflictDoUpdate({
        target: financeClientProfiles.clientId,
        set: { ...values, updatedAt: new Date() },
      })
      .returning();
    if (row === undefined) {
      throw new Error('Não foi possível gravar o contato de cobrança.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Client,
      entityUlid: client.ulid,
      clientUlid: client.ulid,
      event: FinanceEventType.Updated,
      actor: financeActor(ctx),
      after: {
        billingContact: data.contactEmail !== null || data.contactPhone !== null,
        remindersEnabled: row.remindersEnabled,
        receiptEmailEnabled: row.receiptEmailEnabled,
      },
    });
    return row;
  });
  return { profile, message: FINANCE_CORE_MESSAGES.profileSaved };
}

/** Texto da folha Cobrar sem contato (reexportado para as telas do F4-10). */
export const NO_CHARGE_CONTACT_MESSAGE = FINANCE_MESSAGES.noChargeContact;

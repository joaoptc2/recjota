import 'server-only';
import { eq } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { campaignPolicy, clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { campaigns } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone, findClientForForm } from '@/server/modules/clients/queries';
import { CAMPAIGN_MESSAGES, campaignEndUtc, campaignStartUtc } from '@/shared/rules/campaigns';
import { type CampaignFormData, campaignFormSchema } from '@/shared/schemas/campaigns';
import { type CampaignRow, findCampaignByUlid } from '../records';

/**
 * Criar e editar campanha (`SaveCampaign`, POSTS-112). O Laravel não tinha
 * tela nem chamava o `SaveCampaign` (POSTS-113): o caso de uso valida e
 * autoriza aqui (lá "quem chamar valida e autoriza").
 *
 * - Nome obrigatório (até 255), objetivo opcional (até 255), cor `#RRGGBB`
 *   (vazia: `#6366F1`), início e fim opcionais: dias no fuso do cliente,
 *   gravados em UTC (o início às 00:00, o fim às 23:59); o fim não pode vir
 *   antes do início (o Laravel não conferia).
 * - Criar: `campaigns.manage` no cliente (CampaignPolicy `create` + alcance
 *   do cliente, POSTS-155); `created_by` = quem criou. Cliente alheio → 403;
 *   malformado, inexistente ou arquivado → erro no campo.
 * - Editar: campanha por ULID sem escopo, travada; `update` na policy (alheia
 *   → 403); excluída ou de cliente arquivado → 404. Campo vazio limpa o valor
 *   (como a edição do `SaveCampaign`); o cliente não muda.
 * - Não é auditada, como no Laravel (o model não tem `LogsActivity`).
 */

function dates(
  data: CampaignFormData,
  timeZone: string,
): { startsAt: Date | null; endsAt: Date | null } {
  const startsAt = data.startsOn === null ? null : campaignStartUtc(data.startsOn, timeZone);
  if (data.startsOn !== null && startsAt === null) {
    throw ValidationError.field('startsOn', CAMPAIGN_MESSAGES.date);
  }
  const endsAt = data.endsOn === null ? null : campaignEndUtc(data.endsOn, timeZone);
  if (data.endsOn !== null && endsAt === null) {
    throw ValidationError.field('endsOn', CAMPAIGN_MESSAGES.date);
  }
  return { startsAt, endsAt };
}

export async function createCampaign(
  ctx: RequestContext,
  input: unknown,
): Promise<{ campaign: CampaignRow; clientUlid: string }> {
  assertCan(ctx, campaignPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(campaignFormSchema, input);
  return withTransaction(async (tx) => {
    if (data.clientUlid === null) {
      throw ValidationError.field('clientUlid', CAMPAIGN_MESSAGES.client);
    }
    const client = await findClientForForm(
      data.clientUlid,
      'clientUlid',
      CAMPAIGN_MESSAGES.client,
      tx,
    );
    assertCan(ctx, clientPolicy, 'view', client);
    assertCan(ctx, campaignPolicy, 'update', { clientId: client.id });
    const [created] = await tx
      .insert(campaigns)
      .values({
        clientId: client.id,
        name: data.name,
        objective: data.objective,
        color: data.color,
        ...dates(data, displayTimezone(client.timezone)),
        createdBy: actor.id,
      })
      .returning();
    if (created === undefined) {
      throw new Error('Não foi possível gravar a campanha.');
    }
    return { campaign: created, clientUlid: client.ulid };
  });
}

async function lockedCampaign(tx: Transaction, ctx: RequestContext, ulid: string) {
  const { campaign, client } = await findCampaignByUlid(ulid, tx, { forUpdate: true });
  assertCan(ctx, campaignPolicy, 'update', campaign);
  if (client === null) {
    throw new NotFoundError(CAMPAIGN_MESSAGES.clientArchived);
  }
  return { campaign, client };
}

export async function updateCampaign(
  ctx: RequestContext,
  campaignUlid: string,
  input: unknown,
): Promise<{ campaign: CampaignRow; clientUlid: string }> {
  return withTransaction(async (tx) => {
    const { campaign: before, client } = await lockedCampaign(tx, ctx, campaignUlid);
    const data = parseInput(campaignFormSchema, input);
    const [campaign] = await tx
      .update(campaigns)
      .set({
        name: data.name,
        objective: data.objective,
        color: data.color,
        ...dates(data, displayTimezone(client.timezone)),
      })
      .where(eq(campaigns.id, before.id))
      .returning();
    if (campaign === undefined) {
      throw new Error('Campanha sumiu durante a gravação.');
    }
    return { campaign, clientUlid: client.ulid };
  });
}

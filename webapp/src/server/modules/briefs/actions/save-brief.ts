import 'server-only';
import { eq } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { briefPolicy, clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { briefs } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findClientForForm } from '@/server/modules/clients/queries';
import { BriefStatus } from '@/shared/enums';
import { BRIEF_MESSAGES } from '@/shared/rules/briefs';
import { briefFormSchema, briefStatusSchema } from '@/shared/schemas/briefs';
import { type BriefRow, findBriefByUlid } from '../records';

/**
 * Briefings no painel (tela do webapp; no Laravel havia só a tabela, o model
 * e a policy, POSTS-114 a POSTS-117, POSTS-156). Não são auditados, como no
 * Laravel (o model não tem `LogsActivity`).
 */

/**
 * "Registrar briefing": quem tem `briefs.create` e alcança o cliente
 * (BriefPolicy `create` + ClientPolicy `view`: cliente alheio → 403;
 * malformado, inexistente ou arquivado → erro no campo). A tela é do painel;
 * o aprovador do cliente também tem `briefs.create` e usará o mesmo caso de
 * uso nas "Solicitações" do portal (bloco do portal). O briefing nasce
 * "Enviado", com quem o registrou e quando (`submitted_by`/`submitted_at`).
 */
export async function createBrief(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ brief: BriefRow; clientUlid: string }> {
  assertCan(ctx, briefPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(briefFormSchema, input);
  return withTransaction(async (tx) => {
    const client = await findClientForForm(
      data.clientUlid,
      'clientUlid',
      BRIEF_MESSAGES.client,
      tx,
    );
    assertCan(ctx, clientPolicy, 'view', client);
    const [brief] = await tx
      .insert(briefs)
      .values({
        clientId: client.id,
        title: data.title,
        body: data.body,
        status: BriefStatus.Submitted,
        submittedBy: actor.id,
        submittedAt: now,
      })
      .returning();
    if (brief === undefined) {
      throw new Error('Não foi possível gravar o briefing.');
    }
    return { brief, clientUlid: client.ulid };
  });
}

/**
 * Mudar a situação: `briefs.manage` no cliente (BriefPolicy `update`: alheio
 * ou papel sem a permissão → 403); briefing inexistente, excluído ou de
 * cliente arquivado → 404; situação fora de Enviado, Em produção, Atendido e
 * Arquivado → mensagem (o "Rascunho" é do cliente no portal). **Briefing em
 * rascunho → 404:** é do cliente até ele enviar, e a agência não o vê na
 * lista; com o ULID na mão, também não o arquiva nem o envia por ele.
 * Escolher a situação em que já está não grava nada.
 */
export async function changeBriefStatus(
  ctx: RequestContext,
  input: unknown,
): Promise<{ brief: BriefRow; unchanged: boolean }> {
  const parsed = briefStatusSchema.safeParse(input);
  if (!parsed.success) {
    throw ValidationError.fromIssues(
      parsed.error.issues,
      parsed.error.issues[0]?.message ?? BRIEF_MESSAGES.status,
    );
  }
  const status = parsed.data.status as BriefStatus;
  return withTransaction(async (tx) => {
    const { brief: before, clientActive } = await findBriefByUlid(parsed.data.briefUlid, tx, {
      forUpdate: true,
    });
    assertCan(ctx, briefPolicy, 'update', before);
    if (!clientActive) {
      throw new NotFoundError(BRIEF_MESSAGES.clientArchived);
    }
    if (before.status === BriefStatus.Draft) {
      throw new NotFoundError(BRIEF_MESSAGES.draftOfClient);
    }
    if (before.status === status) {
      return { brief: before, unchanged: true };
    }
    const [brief] = await tx
      .update(briefs)
      .set({ status })
      .where(eq(briefs.id, before.id))
      .returning();
    if (brief === undefined) {
      throw new Error('Briefing sumiu durante a gravação.');
    }
    return { brief, unchanged: false };
  });
}

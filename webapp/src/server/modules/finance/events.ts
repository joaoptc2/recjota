import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import { type FinanceEventSnapshot, financeEvents } from '@/server/db/schema';
import { type FinanceEventEntity, FinanceEventSource, type FinanceEventType } from '@/shared/enums';
import type { FinanceEntryRow } from './records';

/**
 * Histórico do financeiro (ESPEC-FASES-2-4, A.6 e H.5; passo F4-3): `finance_events`, só de
 * inclusão (os triggers recusam UPDATE e DELETE), sem `client_id` (guarda só o `client_ulid`, para
 * sobreviver à exclusão LGPD e durar os 5 anos da retenção fiscal), fora do `activity_log` (A.6: a
 * Fase 4 não usa o `activity_log`). Toda mudança dos casos de uso grava um evento na mesma
 * transação, com a hora do banco (`clock_timestamp()`, padrão da coluna).
 *
 * `before`/`after` levam **só campos financeiros**: valores, datas, situação, código, conta,
 * categoria e ULIDs. Nunca e-mail, telefone, observação ou a chave Pix inteira.
 */

export interface FinanceActor {
  userUlid: string | null;
  label: string;
  source: FinanceEventSource;
}

/** Quem agiu: o usuário do contexto (painel) ou a rotina (contexto de sistema). */
export function financeActor(
  ctx: RequestContext,
  source: FinanceEventSource = FinanceEventSource.Painel,
): FinanceActor {
  if (ctx.user === null) {
    return {
      userUlid: null,
      label: ctx.system ? 'Rotina automática' : 'Sistema',
      source:
        ctx.system && source === FinanceEventSource.Painel ? FinanceEventSource.Rotina : source,
    };
  }
  return { userUlid: ctx.user.ulid, label: ctx.user.name, source };
}

export interface RecordFinanceEventInput {
  entity: FinanceEventEntity;
  entityUlid: string | null;
  clientUlid: string | null;
  event: FinanceEventType;
  actor: FinanceActor;
  before?: FinanceEventSnapshot | null;
  after?: FinanceEventSnapshot | null;
  reason?: string | null;
}

export async function recordFinanceEvent(
  db: DbOrTx,
  input: RecordFinanceEventInput,
): Promise<void> {
  await db.insert(financeEvents).values({
    entity: input.entity,
    entityUlid: input.entityUlid,
    clientUlid: input.clientUlid,
    event: input.event,
    actorUserUlid: input.actor.userUlid,
    actorLabel: input.actor.label,
    source: input.actor.source,
    before: input.before ?? null,
    after: input.after ?? null,
    reason: input.reason ?? null,
  });
}

/**
 * Os campos financeiros do título que vão para o histórico. Sem texto livre (descrição, rótulo do
 * job, fornecedor, observação): o histórico sobrevive à exclusão LGPD do cliente, e esses textos
 * podem levar nome de pessoa. Mudança de texto entra como a lista dos campos mudados.
 */
export function entrySnapshot(
  entry: FinanceEntryRow,
  refs: { categoryUlid?: string | null; accountUlid?: string | null } = {},
): FinanceEventSnapshot {
  return {
    direction: entry.direction,
    status: entry.status,
    code: entry.code,
    competence: entry.competence,
    dueOn: entry.dueOn,
    amountCents: Number(entry.amountCents),
    paidCents: Number(entry.paidCents),
    paidOn: entry.paidOn,
    ...(refs.categoryUlid === undefined ? {} : { categoryUlid: refs.categoryUlid }),
    ...(refs.accountUlid === undefined ? {} : { accountUlid: refs.accountUlid }),
    installmentNumber: entry.installmentNumber,
    installmentCount: entry.installmentCount,
    clientVisible: entry.clientVisible,
  };
}

/** Só as chaves que mudaram entre dois retratos (o `before`/`after` do "Editado"). */
export function changedFields(
  before: FinanceEventSnapshot,
  after: FinanceEventSnapshot,
): { before: FinanceEventSnapshot; after: FinanceEventSnapshot } | null {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const b: FinanceEventSnapshot = {};
  const a: FinanceEventSnapshot = {};
  for (const key of keys) {
    if ((before[key] ?? null) !== (after[key] ?? null)) {
      b[key] = before[key] ?? null;
      a[key] = after[key] ?? null;
    }
  }
  return Object.keys(a).length === 0 ? null : { before: b, after: a };
}

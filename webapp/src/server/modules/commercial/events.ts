import 'server-only';
import { desc, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import { commercialEvents } from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { CommercialActorKind, type CommercialEventType } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { CHAIN_GENESIS, canonicalJson, chainHash } from '@/shared/rules/evidence';

/**
 * Trilha do comercial com hash encadeado (ESPEC-FASES-2-4, G.5.1, `appendCommercialEvent`): uma
 * cadeia por documento (`quote:<ulid>`, `contract:<ulid>`, `lead:<ulid>`), só de inclusão
 * (`commercial_events` tem `recjota_forbid_update`). Quem chama já segura a trava do documento.
 *
 * O payload do hash é `{documentKey, seq, type, actorKind, actorLabel, data, occurredAt}` — sem
 * `actor_user_id`, que vira nulo quando a pessoa é excluída e quebraria a cadeia (nota c0c1,
 * decisão 3; o mesmo payload da fábrica `createCommercialEvent`). A hora vem do Postgres
 * (`clock_timestamp()`, `dbClock`) e é gravada igual à do payload. Duas inclusões no mesmo
 * documento ao mesmo tempo colidem no único `(document_key, seq)` → 409 com o texto da trilha.
 */

export interface CommercialActor {
  kind: CommercialActorKind;
  userId: number | null;
  /** Nome que a trilha mostra ("Ana Owner", "Cliente", "Sistema"). */
  label: string;
}

export interface CommercialEventRefs {
  quoteId?: number | null;
  contractId?: number | null;
  leadId?: number | null;
}

export interface AppendCommercialEvent {
  documentKey: string;
  type: CommercialEventType;
  actor: CommercialActor;
  ip?: string | null;
  userAgent?: string | null;
  /** Só ULIDs, hashes, versão e e-mail mascarado. */
  data?: Record<string, unknown>;
  refs: CommercialEventRefs;
}

/** Quem agiu pela equipe (o usuário do contexto). */
export function userActor(ctx: RequestContext): CommercialActor {
  return {
    kind: CommercialActorKind.User,
    userId: ctx.user?.id ?? null,
    label: ctx.user?.name ?? 'Equipe',
  };
}

export function leadDocumentKey(leadUlid: string): string {
  return `lead:${leadUlid}`;
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { code?: unknown }).code === '23505') {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function appendCommercialEvent(
  tx: DbOrTx,
  event: AppendCommercialEvent,
): Promise<{ seq: number; hash: string }> {
  const [last] = await tx
    .select({ seq: commercialEvents.seq, hash: commercialEvents.hash })
    .from(commercialEvents)
    .where(eq(commercialEvents.documentKey, event.documentKey))
    .orderBy(desc(commercialEvents.seq))
    .limit(1);
  const seq = (last?.seq ?? 0) + 1;
  const occurredAt = await dbClock(tx);
  const data = event.data ?? {};
  const payload = {
    documentKey: event.documentKey,
    seq,
    type: event.type,
    actorKind: event.actor.kind,
    actorLabel: event.actor.label,
    data,
    occurredAt: occurredAt.toISOString(),
  };
  const prevHash = last?.hash ?? null;
  const hash = chainHash(prevHash ?? CHAIN_GENESIS, canonicalJson(payload));
  try {
    await tx.insert(commercialEvents).values({
      quoteId: event.refs.quoteId ?? null,
      contractId: event.refs.contractId ?? null,
      leadId: event.refs.leadId ?? null,
      documentKey: event.documentKey,
      seq,
      type: event.type,
      actorKind: event.actor.kind,
      actorUserId: event.actor.userId,
      actorLabel: event.actor.label,
      ip: event.ip ?? null,
      userAgent: event.userAgent ?? null,
      data,
      occurredAt,
      prevHash,
      hash,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ConflictError(COMMERCIAL_MESSAGES.trail.conflict);
    }
    throw error;
  }
  return { seq, hash };
}

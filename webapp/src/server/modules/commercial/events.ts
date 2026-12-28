import 'server-only';
import { and, asc, desc, eq, isNotNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx, Transaction } from '@/server/db/client';
import {
  commercialEvents,
  commercialLeads,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quotes,
} from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { dbClock } from '@/server/lib/evidence';
import { CommercialActorKind, type CommercialEventType } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  CHAIN_GENESIS,
  type ChainEvent,
  type ChainHead,
  type ChainVerification,
  canonicalJson,
  chainHash,
  verifyChain,
} from '@/shared/rules/evidence';

/**
 * Trilha do comercial (ESPEC-FASES-2-4, G.3.2 item 15 e G.5.1; passo C2): `commercial_events`, só
 * de inclusão (o trigger `recjota_forbid_update` recusa UPDATE), uma cadeia de hash por documento
 * (`quote:<ulid>`, `contract:<ulid>`, `lead:<ulid>`). Cada evento leva o `seq` seguinte do documento,
 * a hora do banco (`clock_timestamp()`, não a do Node) e `hash = chainHash(anterior ?? GENESIS,
 * canonicalJson(payload))`.
 *
 * O payload do hash é remontado das colunas do evento (`commercialEventPayload`): documento, `seq`,
 * tipo, quem (tipo e rótulo), IP, navegador, dados e hora. **Fora dele** fica o `actor_user_id`, que
 * vira nulo quando a pessoa é excluída (a cadeia não pode quebrar por isso), e as FKs do documento
 * (a chave já diz qual é). `data` leva só ULIDs, hashes, versão e e-mail mascarado.
 *
 * Quem acrescenta já segura a trava do documento (a ordem global das travas do módulo): dois eventos
 * do mesmo documento nunca disputam o mesmo `seq`. Se disputarem (bug ou trava esquecida), o índice
 * único `(document_key, seq)` recusa e a ação responde 409 "Outra ação mudou este documento agora.
 * Atualize a página." — a transação inteira volta.
 */

export type CommercialEventRow = typeof commercialEvents.$inferSelect;

/** Chave da cadeia de um orçamento, contrato ou contato. */
export function quoteDocumentKey(quoteUlid: string): string {
  return `quote:${quoteUlid}`;
}
export function contractDocumentKey(contractUlid: string): string {
  return `contract:${contractUlid}`;
}
export function leadDocumentKey(leadUlid: string): string {
  return `lead:${leadUlid}`;
}

export interface CommercialEventActor {
  kind: CommercialActorKind;
  /** Usuário da agência ou do portal (nulo no link público e no sistema). */
  userId?: number | null;
  /** Rótulo legível: "Marina (agência)", "Ana Souza (link)", "Sistema". */
  label: string;
}

/** Quem agiu pela equipe (o usuário do contexto; C4). */
export function userActor(ctx: RequestContext): CommercialEventActor {
  return {
    kind: CommercialActorKind.User,
    userId: ctx.user?.id ?? null,
    label: ctx.user?.name ?? 'Equipe',
  };
}

export interface AppendCommercialEventInput {
  documentKey: string;
  type: CommercialEventType;
  actor: CommercialEventActor;
  ip?: string | null;
  userAgent?: string | null;
  /** Só ULIDs, hashes, versão e e-mail mascarado (nunca o código, o token ou o e-mail inteiro). */
  data?: Record<string, unknown>;
  /** As FKs do documento (para a cascata da exclusão). */
  refs: { quoteId?: number | null; contractId?: number | null; leadId?: number | null };
}

/** As colunas que entram no hash (a mesma forma ao gravar e ao conferir). */
export interface CommercialEventPayloadSource {
  documentKey: string;
  seq: number;
  type: string;
  actorKind: string;
  actorLabel: string;
  ip: string | null;
  userAgent: string | null;
  data: Record<string, unknown>;
  occurredAt: Date;
}

/** O payload canônico do evento (fora: `actor_user_id` e as FKs, que podem virar nulo). */
export function commercialEventPayload(
  event: CommercialEventPayloadSource,
): Record<string, unknown> {
  return {
    documentKey: event.documentKey,
    seq: event.seq,
    type: event.type,
    actorKind: event.actorKind,
    actorLabel: event.actorLabel,
    ip: event.ip,
    userAgent: event.userAgent,
    data: event.data,
    occurredAt: event.occurredAt.toISOString(),
  };
}

/** O hash de um evento, dado o hash do anterior (`null` no primeiro). */
export function commercialEventHash(
  prevHash: string | null,
  event: CommercialEventPayloadSource,
): string {
  return chainHash(prevHash ?? CHAIN_GENESIS, canonicalJson(commercialEventPayload(event)));
}

function isSeqConflict(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const { code, constraint } = current as { code?: unknown; constraint?: unknown };
    if (code === '23505') {
      return constraint === undefined || constraint === 'commercial_events_document_key_seq_unique';
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Acrescenta um evento à cadeia do documento. Quem chama já segura a trava do documento; a hora vem
 * do banco. Devolve o evento gravado (o `hash` serve de âncora no aceite e no signatário).
 */
export async function appendCommercialEvent(
  tx: Transaction,
  input: AppendCommercialEventInput,
): Promise<CommercialEventRow> {
  const [last] = await tx
    .select({ seq: commercialEvents.seq, hash: commercialEvents.hash })
    .from(commercialEvents)
    .where(eq(commercialEvents.documentKey, input.documentKey))
    .orderBy(desc(commercialEvents.seq))
    .limit(1);
  const occurredAt = await dbClock(tx);
  const source: CommercialEventPayloadSource = {
    documentKey: input.documentKey,
    seq: (last?.seq ?? 0) + 1,
    type: input.type,
    actorKind: input.actor.kind,
    actorLabel: input.actor.label,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    data: input.data ?? {},
    occurredAt,
  };
  const prevHash = last?.hash ?? null;
  try {
    const [row] = await tx
      .insert(commercialEvents)
      .values({
        quoteId: input.refs.quoteId ?? null,
        contractId: input.refs.contractId ?? null,
        leadId: input.refs.leadId ?? null,
        documentKey: source.documentKey,
        seq: source.seq,
        type: input.type,
        actorKind: input.actor.kind,
        actorUserId: input.actor.userId ?? null,
        actorLabel: source.actorLabel,
        ip: source.ip,
        userAgent: source.userAgent,
        data: source.data,
        occurredAt,
        prevHash,
        hash: commercialEventHash(prevHash, source),
      })
      .returning();
    if (row === undefined) {
      throw new Error('A trilha não devolveu o evento gravado.');
    }
    return row;
  } catch (error) {
    if (isSeqConflict(error)) {
      throw new ConflictError(COMMERCIAL_MESSAGES.trail.conflict, { cause: error });
    }
    throw error;
  }
}

/** Os eventos de um documento, em ordem. */
export async function listCommercialEvents(
  db: DbOrTx,
  documentKey: string,
): Promise<CommercialEventRow[]> {
  return db
    .select()
    .from(commercialEvents)
    .where(eq(commercialEvents.documentKey, documentKey))
    .orderBy(asc(commercialEvents.seq));
}

/** O elo da cadeia de um evento gravado (para `verifyChain`). */
export function chainEventOf(row: CommercialEventRow): ChainEvent {
  return {
    seq: row.seq,
    prevHash: row.prevHash,
    hash: row.hash,
    payload: commercialEventPayload({
      documentKey: row.documentKey,
      seq: row.seq,
      type: row.type,
      actorKind: row.actorKind,
      actorLabel: row.actorLabel,
      ip: row.ip,
      userAgent: row.userAgent,
      data: row.data,
      occurredAt: row.occurredAt,
    }),
  };
}

type TrailAnchor = { hash: string; seq?: number };

/**
 * O que a trilha de um documento precisa conter, gravado fora dela (C16, achado C15-02): a cabeça
 * (`trail_seq`/`trail_hash` do orçamento, do contrato ou do contato, que o banco avança a cada
 * evento) e os `event_hash` do aceite (orçamento) e dos signatários de todas as versões
 * (contrato). Documento que não existe mais (excluído) não tem cabeça: a conferência fica só
 * com a cadeia.
 */
export async function commercialTrailAnchors(
  db: DbOrTx,
  documentKey: string,
): Promise<{ head: ChainHead | undefined; anchors: TrailAnchor[] }> {
  const separator = documentKey.indexOf(':');
  const kind = documentKey.slice(0, separator);
  const ulid = documentKey.slice(separator + 1);
  if (kind === 'quote') {
    const [row] = await db
      .select({ id: quotes.id, seq: quotes.trailSeq, hash: quotes.trailHash })
      .from(quotes)
      .where(eq(quotes.ulid, ulid))
      .limit(1);
    if (row === undefined) {
      return { head: undefined, anchors: [] };
    }
    const accepted = await db
      .select({ hash: quoteAcceptances.eventHash })
      .from(quoteAcceptances)
      .where(eq(quoteAcceptances.quoteId, row.id));
    return { head: { seq: row.seq, hash: row.hash }, anchors: accepted };
  }
  if (kind === 'contract') {
    const [row] = await db
      .select({ id: contracts.id, seq: contracts.trailSeq, hash: contracts.trailHash })
      .from(contracts)
      .where(eq(contracts.ulid, ulid))
      .limit(1);
    if (row === undefined) {
      return { head: undefined, anchors: [] };
    }
    const signed = await db
      .select({ hash: contractSigners.eventHash })
      .from(contractSigners)
      .innerJoin(contractVersions, eq(contractVersions.id, contractSigners.contractVersionId))
      .where(and(eq(contractVersions.contractId, row.id), isNotNull(contractSigners.eventHash)));
    return {
      head: { seq: row.seq, hash: row.hash },
      anchors: signed.map((signer) => ({ hash: signer.hash as string })),
    };
  }
  if (kind === 'lead') {
    const [row] = await db
      .select({ seq: commercialLeads.trailSeq, hash: commercialLeads.trailHash })
      .from(commercialLeads)
      .where(eq(commercialLeads.ulid, ulid))
      .limit(1);
    return { head: row === undefined ? undefined : { seq: row.seq, hash: row.hash }, anchors: [] };
  }
  return { head: undefined, anchors: [] };
}

/**
 * Confere a trilha de um documento (o selo "Trilha íntegra", a página de evidências). Sempre com
 * as âncoras gravadas fora dela (`commercialTrailAnchors`: a cabeça do documento, o aceite, os
 * signatários) — sem elas, apagar o último evento passava despercebido (C15-02). `anchors` soma
 * outras, se quem chama tiver.
 */
export async function verifyCommercialTrail(
  db: DbOrTx,
  documentKey: string,
  anchors: ReadonlyArray<TrailAnchor> = [],
): Promise<ChainVerification> {
  const rows = await listCommercialEvents(db, documentKey);
  const stored = await commercialTrailAnchors(db, documentKey);
  return verifyChain(rows.map(chainEventOf), {
    anchors: [...stored.anchors, ...anchors],
    head: stored.head,
  });
}

import 'server-only';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, eq, gt, gte, isNull, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { approvalLinks, clients, posts } from '@/server/db/schema';
import { recordPostVersion } from '@/server/modules/posts/persistence';
import { transitionPost } from '@/server/modules/posts/transition';
import { resolveStoragePath } from '@/server/storage';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import { isLocked, requiresApproval } from '@/shared/rules/post-lifecycle';
import {
  GUARD_TEXT,
  type GuardGroup,
  guardPlan,
  isPostUlid,
  RESTORE_LIST_MAX_AGE_HOURS,
  type RestorePoint,
} from '@/shared/rules/restore-guard';

/**
 * Proteção contra publicar em dobro quando o banco volta para trás (regras em
 * `src/shared/rules/restore-guard.ts`; DEPLOY.md 6.9, 6.14, 8.4 e 10.3; ARQUITETURA §32).
 *
 * 1. Com o banco **atual** (antes de restaurar ou de apagar): `listGuardCandidates` acha o que foi
 *    publicado ou alterado depois do ponto, e `saveRestoreList` guarda os ULIDs num arquivo do
 *    volume `storage` (que a restauração do banco não toca).
 * 2. Com o banco **restaurado** (antes de ligar o worker): `applyRestoreList` leva cada um ao
 *    estado seguro (`protectPost`): o publicado a "Cancelado", o alterado a "Rascunho", com os
 *    links de aprovação revogados, a versão nova e a auditoria.
 */

export interface GuardCandidate {
  ulid: string;
  clientName: string | null;
  group: GuardGroup;
  status: PostStatus;
  deleted: boolean;
  publishedAt: Date | null;
  updatedAt: Date;
  scheduledAt: Date | null;
}

/**
 * Publicado ou alterado depois do ponto, no banco atual (excluídos também: no banco restaurado
 * podem voltar vivos). Alterado = gravado pelo webapp (`lock_version` > 0: o trigger soma 1 a
 * cada UPDATE, e o importador grava 0) depois do ponto; na importação, qualquer gravação.
 */
export async function listGuardCandidates(
  ctx: RequestContext,
  point: RestorePoint,
): Promise<GuardCandidate[]> {
  const touched = gt(posts.lockVersion, 0);
  const published: SQL =
    point.kind === 'import'
      ? (and(eq(posts.status, PostStatus.Published), touched) as SQL)
      : (and(eq(posts.status, PostStatus.Published), gte(posts.publishedAt, point.at)) as SQL);
  const changed: SQL =
    point.kind === 'import' ? touched : (and(touched, gte(posts.updatedAt, point.at)) as SQL);
  const rows = await getDb()
    .select({
      ulid: posts.ulid,
      clientName: clients.name,
      status: posts.status,
      deletedAt: posts.deletedAt,
      publishedAt: posts.publishedAt,
      updatedAt: posts.updatedAt,
      scheduledAt: posts.scheduledAt,
      lockVersion: posts.lockVersion,
    })
    .from(posts)
    .leftJoin(clients, eq(clients.id, posts.clientId))
    .where(and(tenantScope(ctx, posts.clientId), or(published, changed)))
    .orderBy(sql`coalesce(${posts.publishedAt}, ${posts.updatedAt}) asc`, asc(posts.id));
  return rows.map((row) => {
    const isPublished =
      row.status === PostStatus.Published &&
      (point.kind === 'import'
        ? row.lockVersion > 0
        : row.publishedAt !== null && row.publishedAt.getTime() >= point.at.getTime());
    return {
      ulid: row.ulid,
      clientName: row.clientName,
      group: isPublished ? 'published' : 'changed',
      status: row.status,
      deleted: row.deletedAt !== null,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
      scheduledAt: row.scheduledAt,
    };
  });
}

/** A lista fica no volume `storage`: a restauração do banco e o `dropdb` não a apagam. */
export const RESTORE_LIST_PATH = 'manutencao/lista-restauracao.json';

const ulidList = z.array(z.string().refine(isPostUlid)).max(100_000);
const storedListSchema = z.object({
  format: z.literal(1),
  point: z.string().max(64),
  pointLabel: z.string().max(120),
  createdAt: z.iso.datetime(),
  published: ulidList,
  changed: ulidList,
  appliedAt: z.iso.datetime().nullable(),
});
export type StoredRestoreList = z.infer<typeof storedListSchema>;

async function writeList(list: StoredRestoreList): Promise<void> {
  const file = resolveStoragePath(RESTORE_LIST_PATH);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const partial = `${file}.part`;
  await writeFile(partial, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  await rename(partial, file);
}

/** Guarda (substitui) a lista: só ULIDs, sem nome de cliente nem legenda. */
export async function saveRestoreList(
  point: RestorePoint,
  candidates: readonly GuardCandidate[],
  now: Date,
): Promise<StoredRestoreList> {
  const list: StoredRestoreList = {
    format: 1,
    point: point.key,
    pointLabel: point.label,
    createdAt: now.toISOString(),
    published: candidates.filter((c) => c.group === 'published').map((c) => c.ulid),
    changed: candidates.filter((c) => c.group === 'changed').map((c) => c.ulid),
    appliedAt: null,
  };
  await writeList(list);
  return list;
}

export type ReadListResult =
  | { kind: 'ok'; list: StoredRestoreList }
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'other_point'; list: StoredRestoreList }
  | { kind: 'expired'; list: StoredRestoreList };

/** A lista do mesmo ponto, feita há menos de 24 h (a restauração vem logo depois dela). */
export async function readRestoreList(point: RestorePoint, now: Date): Promise<ReadListResult> {
  let raw: string;
  try {
    raw = await readFile(resolveStoragePath(RESTORE_LIST_PATH), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'missing' };
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'invalid' };
  }
  const result = storedListSchema.safeParse(parsed);
  if (!result.success) {
    return { kind: 'invalid' };
  }
  const list = result.data;
  if (list.point !== point.key) {
    return { kind: 'other_point', list };
  }
  const age = now.getTime() - new Date(list.createdAt).getTime();
  if (age > RESTORE_LIST_MAX_AGE_HOURS * 3_600_000 || age < -60_000) {
    return { kind: 'expired', list };
  }
  return { kind: 'ok', list };
}

export type GuardResult =
  | {
      kind: 'canceled' | 'drafted';
      ulid: string;
      clientName: string | null;
      previousStatus: PostStatus;
    }
  | {
      kind: 'unchanged';
      ulid: string;
      clientName: string | null;
      reason: keyof typeof GUARD_TEXT.reason;
    }
  | { kind: 'missing'; ulid: string }
  | { kind: 'locked'; ulid: string; clientName: string | null };

/**
 * Leva um post ao estado seguro (`guardPlan`): o publicado depois do ponto a "Cancelado", o
 * alterado a "Rascunho". Na mesma transação, com o post travado: as transições legais
 * (`transitionPost`; "Publicando" passa por "Falhou" permanente), a versão nova (o pedido pendente
 * da versão antiga não decide nem é lembrado; no rascunho, a aprovação volta a ser pedida), os
 * links de aprovação revogados e a auditoria. Post que não existe (criado depois do ponto) →
 * `missing`; travado pelo motor (lock de 15 min) → `locked`, sem mexer.
 */
export async function protectPost(
  ctx: RequestContext,
  input: { postUlid: string; group: GuardGroup; manual?: boolean },
  now: Date,
): Promise<GuardResult> {
  const ulid = input.postUlid.toUpperCase();
  if (!isPostUlid(ulid)) {
    return { kind: 'missing', ulid };
  }
  return withTransaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(posts)
      .where(and(eq(posts.ulid, ulid), tenantScope(ctx, posts.clientId)))
      .limit(1)
      .for('update');
    if (before === undefined) {
      return { kind: 'missing', ulid } as const;
    }
    assertCan(ctx, postPolicy, 'reschedule', before);
    const [client] = await tx
      .select({ name: clients.name })
      .from(clients)
      .where(eq(clients.id, before.clientId))
      .limit(1);
    const clientName = client?.name ?? null;
    const plan = guardPlan(input.group, {
      status: before.status,
      deleted: before.deletedAt !== null,
    });
    if (plan.kind === 'none') {
      return { kind: 'unchanged', ulid, clientName, reason: plan.reason } as const;
    }
    if (isLocked(before, now)) {
      return { kind: 'locked', ulid, clientName } as const;
    }
    const cleared = { nextAttemptAt: null, lockedAt: null, lockedBy: null };
    let current = before;
    for (const [index, step] of plan.steps.entries()) {
      const last = index === plan.steps.length - 1;
      const extra =
        step === PostStatus.Failed
          ? { lastErrorIsPermanent: true }
          : last
            ? {
                currentVersion: before.currentVersion + 1,
                ...(step === PostStatus.Draft && requiresApproval(before)
                  ? { approvalStatus: ApprovalStatus.Pending, approvedVersion: null }
                  : {}),
              }
            : {};
      current = await transitionPost(tx, current, step, { ...cleared, ...extra });
    }
    await recordPostVersion(
      tx,
      current,
      plan.target === PostStatus.Draft
        ? GUARD_TEXT.versionDrafted
        : input.manual
          ? GUARD_TEXT.versionCanceledByHand
          : GUARD_TEXT.versionCanceled,
      null,
    );
    await tx
      .update(approvalLinks)
      .set({ revokedAt: now })
      .where(and(eq(approvalLinks.postId, before.id), isNull(approvalLinks.revokedAt)));
    await auditModelChange(
      {
        model: 'Post',
        event: 'updated',
        subjectId: before.id,
        before,
        after: current,
        causer: ctx,
      },
      tx,
    );
    return {
      kind: plan.target === PostStatus.Draft ? 'drafted' : 'canceled',
      ulid,
      clientName,
      previousStatus: before.status,
    } as const;
  });
}

/**
 * Aplica a lista ao banco restaurado: primeiro os publicados, depois os alterados. Com algum post
 * travado, a lista continua guardada (rode de novo); senão, marca a aplicação (rodar outra vez
 * só confirma: tudo já está seguro).
 */
export async function applyRestoreList(
  ctx: RequestContext,
  list: StoredRestoreList,
  now: Date,
): Promise<GuardResult[]> {
  const results: GuardResult[] = [];
  for (const ulid of list.published) {
    results.push(await protectPost(ctx, { postUlid: ulid, group: 'published' }, now));
  }
  for (const ulid of list.changed) {
    if (!list.published.includes(ulid)) {
      results.push(await protectPost(ctx, { postUlid: ulid, group: 'changed' }, now));
    }
  }
  if (!results.some((result) => result.kind === 'locked')) {
    await writeList({ ...list, appliedAt: now.toISOString() });
  }
  return results;
}

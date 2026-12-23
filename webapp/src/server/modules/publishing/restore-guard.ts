import 'server-only';
import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { auditModelChange, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import {
  approvalLinkPolicy,
  clientPolicy,
  cloudConnectionPolicy,
  financeChargeLinkPolicy,
  galleryPolicy,
  galleryReviewerPolicy,
  invitationPolicy,
  postPolicy,
  socialAccountPolicy,
  userPolicy,
} from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { linkedClientIds, tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  clients,
  clientUser,
  cloudConnections,
  commercialLeads,
  financeChargeLinks,
  financeEntries,
  galleries,
  galleryReviewers,
  invitations,
  MorphType,
  posts,
  quotes,
  sessions,
  socialAccounts,
  systemHeartbeats,
  users,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import type { Logger } from '@/server/lib/logger';
import { findClientByUlidWithArchived } from '@/server/modules/clients/queries';
import {
  type AppliedCommercialRestore,
  applyCommercialRestore,
} from '@/server/modules/commercial/restore';
import { financeActor } from '@/server/modules/finance/events';
import { type AppliedFinanceRestore, applyFinanceRestore } from '@/server/modules/finance/restore';
import { recordGalleryActivity, recordGalleryEvent } from '@/server/modules/galleries/activity';
import { transitionGallery } from '@/server/modules/galleries/transition';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { recordPostVersion } from '@/server/modules/posts/persistence';
import { transitionPost } from '@/server/modules/posts/transition';
import { revokePublicLinksOfEmail } from '@/server/modules/public-links/revoke';
import { readHeartbeat } from '@/server/modules/system/heartbeat';
import { OWNER_GUARD_LOCK } from '@/server/modules/users/rules';
import {
  ApprovalStatus,
  ConnectionStatus,
  FinanceChargeLinkRevokedReason,
  FinanceEventSource,
  GalleryClosedReason,
  GalleryEventKind,
  GalleryStatus,
  PostStatus,
} from '@/shared/enums';
import { CLOUD_MESSAGES } from '@/shared/rules/cloud';
import { isLocked, requiresApproval } from '@/shared/rules/post-lifecycle';
import {
  GUARD_TEXT,
  type GuardGroup,
  guardPlan,
  IMPORT_MARK_NAME,
  isPostUlid,
  isRoleDemotion,
  membershipKey,
  parseMembershipKey,
  parseRoleChangeKey,
  type RestorePoint,
  type RevokedAccess,
  revokedOf,
  roleChangeKey,
} from '@/shared/rules/restore-guard';
import { WORKER_STALE_MINUTES } from '@/shared/rules/system-health';
import { type StoredRestoreList, writeRestoreList } from './restore-list';

/**
 * Proteção contra publicar em dobro quando o banco volta para trás (regras em
 * `src/shared/rules/restore-guard.ts`; DEPLOY.md 6.9, 6.14, 8.4 e 10.3; ARQUITETURA §32).
 *
 * 1. Com o banco **atual** (antes de restaurar ou de apagar) e o worker parado:
 *    `listGuardCandidates` acha o que foi publicado, cancelado ou alterado depois do ponto,
 *    `listErasedClients` os clientes excluídos de vez (LGPD) depois dele, e `saveRestoreList`
 *    guarda os ULIDs num arquivo do volume `storage` (que a restauração do banco não toca) —
 *    somando-os aos de uma lista do mesmo ponto que ainda não foi aplicada (o banco que volta duas
 *    vezes antes de ligar o worker) — e `listRevokedAccess` os acessos retirados depois dele.
 * 2. Com o banco **restaurado** (antes de ligar o worker): `applyRestoreList` leva cada post ao
 *    estado seguro (`protectPost`): o publicado e o cancelado a "Cancelado", o alterado a
 *    "Rascunho", com os links de aprovação revogados, a versão nova e a auditoria; refaz a
 *    exclusão dos clientes da lista (`reEraseClient`); retira de novo os acessos
 *    (`reapplyRevocations`) e encerra todas as sessões.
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
 * Publicado, cancelado ou alterado depois do ponto, no banco atual (excluídos também: no banco
 * restaurado podem voltar vivos). Alterado = gravado pelo webapp (`lock_version` > 0: o trigger
 * soma 1 a cada UPDATE, e o importador grava 0) depois do ponto; na importação, qualquer gravação.
 * O cancelado entra no grupo do publicado: no webapp só a CLI cancela, e sempre porque o post já
 * está no Instagram (inclusive o `posts:after-restore` de uma volta anterior) — ele volta
 * "Cancelado", nunca "Rascunho".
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
    // Na lista só entra o cancelado gravado depois do ponto (`changed`).
    const isCanceled = row.status === PostStatus.Canceled;
    return {
      ulid: row.ulid,
      clientName: row.clientName,
      group: isPublished || isCanceled ? 'published' : 'changed',
      status: row.status,
      deleted: row.deletedAt !== null,
      publishedAt: row.publishedAt,
      updatedAt: row.updatedAt,
      scheduledAt: row.scheduledAt,
    };
  });
}

export interface ErasedClient {
  ulid: string;
  name: string | null;
  erasedAt: Date;
}

/**
 * Clientes excluídos de vez (LGPD) depois do ponto: o registro `erase` que a exclusão deixa na
 * auditoria (com o `client_ulid`, que só o webapp grava — o do Laravel importado não tem). No banco
 * restaurado (ou reimportado), o cliente volta inteiro: posts agendados, conta conectada com o
 * token, as pessoas removidas.
 */
export async function listErasedClients(point: RestorePoint): Promise<ErasedClient[]> {
  const ulid = sql<string | null>`${activityLog.properties} ->> 'client_ulid'`;
  const rows = await getDb()
    .select({
      ulid,
      name: sql<string | null>`${activityLog.properties} ->> 'nome'`,
      createdAt: activityLog.createdAt,
    })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.event, 'erase'),
        eq(activityLog.logName, 'Client'),
        sql`${ulid} is not null`,
        point.kind === 'instant' ? gte(activityLog.createdAt, point.at) : undefined,
      ),
    )
    .orderBy(asc(activityLog.createdAt), asc(activityLog.id));
  const seen = new Map<string, ErasedClient>();
  for (const row of rows) {
    const key = (row.ulid ?? '').toUpperCase();
    if (isPostUlid(key) && !seen.has(key)) {
      seen.set(key, { ulid: key, name: row.name, erasedAt: row.createdAt });
    }
  }
  return [...seen.values()];
}

/**
 * A hora da importação do Laravel (a linha `IMPORT_MARK_NAME` de `system_heartbeats`, gravada na
 * transação da importação com o relógio do webapp); `null` sem ela.
 */
export async function importMark(db: DbOrTx = getDb()): Promise<Date | null> {
  const [row] = await db
    .select({ at: systemHeartbeats.lastRunAt })
    .from(systemHeartbeats)
    .where(eq(systemHeartbeats.name, IMPORT_MARK_NAME))
    .limit(1);
  return row?.at ?? null;
}

/**
 * Desde quando contar os acessos retirados: a hora do backup; na importação, a marca do
 * importador (sem ela, tudo o que está retirado — retirar de novo o que já veio retirado do Laravel
 * não muda nada).
 */
async function revokedSince(point: RestorePoint): Promise<Date | null> {
  return point.kind === 'instant' ? point.at : importMark();
}

const since = (column: Parameters<typeof gte>[0], at: Date | null) =>
  at === null ? undefined : gte(column, at);

/**
 * Os acessos retirados depois do ponto, no banco atual (`RevokedAccess`): links de aprovação e
 * convites com `revoked_at`, contas do Instagram com `deleted_at` (o "Desconectar" apaga o token e
 * exclui a conta), conexões de nuvem desfeitas (`revoked` sem token), pessoas desativadas e acessos
 * a cliente removidos (o registro `member_removed` da auditoria, só do webapp) que continuam
 * removidos. Com o banco restaurado, tudo isso volta a valer. E os convites **aceitos** depois do
 * ponto, todos (`accepted_at`): a conta criada sai com o banco e o convite volta pendente — quem o
 * recebeu entraria de novo, mesmo que tenha sido desativado ou perdido o acesso depois; quem ainda
 * deve entrar recebe um convite novo.
 */
export async function listRevokedAccess(
  ctx: RequestContext,
  point: RestorePoint,
): Promise<RevokedAccess> {
  const at = await revokedSince(point);
  const db = getDb();
  const ulids = (rows: Array<{ ulid: string }>) => rows.map((row) => row.ulid);
  const approvalLinkRows = await db
    .select({ ulid: approvalLinks.ulid })
    .from(approvalLinks)
    .where(
      and(
        tenantScope(ctx, approvalLinks.clientId),
        isNotNull(approvalLinks.revokedAt),
        since(approvalLinks.revokedAt, at),
      ),
    )
    .orderBy(asc(approvalLinks.id));
  const invitationRows = await db
    .select({ ulid: invitations.ulid })
    .from(invitations)
    .where(
      and(
        or(isNull(invitations.clientId), tenantScope(ctx, invitations.clientId)),
        isNotNull(invitations.revokedAt),
        since(invitations.revokedAt, at),
      ),
    )
    .orderBy(asc(invitations.id));
  const acceptedRows = await db
    .select({ ulid: invitations.ulid })
    .from(invitations)
    .where(
      and(
        or(isNull(invitations.clientId), tenantScope(ctx, invitations.clientId)),
        isNotNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
        since(invitations.acceptedAt, at),
      ),
    )
    .orderBy(asc(invitations.id));
  const accountRows = await db
    .select({ ulid: socialAccounts.ulid })
    .from(socialAccounts)
    .where(
      and(
        tenantScope(ctx, socialAccounts.clientId),
        isNotNull(socialAccounts.deletedAt),
        since(socialAccounts.deletedAt, at),
      ),
    )
    .orderBy(asc(socialAccounts.id));
  const cloudRows = await db
    .select({ ulid: cloudConnections.ulid })
    .from(cloudConnections)
    .where(
      and(
        isNotNull(cloudConnections.clientId),
        tenantScope(ctx, cloudConnections.clientId),
        eq(cloudConnections.status, ConnectionStatus.Revoked),
        isNull(cloudConnections.accessToken),
        since(cloudConnections.updatedAt, at),
      ),
    )
    .orderBy(asc(cloudConnections.id));
  const peopleRows = await db
    .select({ ulid: users.ulid })
    .from(users)
    .where(and(eq(users.isActive, false), isNull(users.deletedAt), since(users.updatedAt, at)))
    .orderBy(asc(users.id));
  const removedUserId = sql<string>`${activityLog.properties} ->> 'user_id'`;
  const membershipRows = await db
    .selectDistinct({ user: users.ulid, client: clients.ulid })
    .from(activityLog)
    .innerJoin(clients, eq(clients.id, activityLog.subjectId))
    .innerJoin(
      users,
      sql`${removedUserId} ~ '^[0-9]+$' and ${users.id} = (${removedUserId})::bigint`,
    )
    .where(
      and(
        eq(activityLog.event, 'member_removed'),
        eq(activityLog.subjectType, MorphType.Client),
        tenantScope(ctx, clients.id),
        since(activityLog.createdAt, at),
        sql`not exists (select 1 from ${clientUser} where ${clientUser.clientId} = ${clients.id} and ${clientUser.userId} = ${users.id})`,
      ),
    );
  // O papel no ponto é o "antes" do primeiro `role_changed` depois dele; o de agora, o da pessoa.
  const oldRole = sql<string>`${activityLog.properties} -> 'old' ->> 'role'`;
  const roleRows = await db
    .select({
      user: users.ulid,
      current: users.role,
      atPoint: sql<
        string | null
      >`(array_agg(${oldRole} order by ${activityLog.createdAt}, ${activityLog.id}))[1]`,
    })
    .from(activityLog)
    .innerJoin(
      users,
      and(eq(users.id, activityLog.subjectId), isNull(users.deletedAt), isNotNull(users.role)),
    )
    .where(
      and(
        eq(activityLog.event, 'role_changed'),
        eq(activityLog.subjectType, MorphType.User),
        since(activityLog.createdAt, at),
      ),
    )
    .groupBy(users.id, users.ulid, users.role)
    .orderBy(asc(users.id));
  const roleChanges: string[] = [];
  for (const row of roleRows) {
    if (RoleName.is(row.atPoint) && RoleName.is(row.current) && row.atPoint !== row.current) {
      roleChanges.push(roleChangeKey(row.user, row.atPoint, row.current));
    }
  }
  // Galerias (Fase 2, ESPEC A.15). Os links: desativados ou reemitidos depois do ponto (o token
  // velho voltaria a abrir) e todos os das galerias com o PIN trocado depois dele (o PIN velho
  // voltaria a valer); a auditoria (`link_revoked`/`link_issued`) traz também as pessoas que já
  // saíram da galeria (no banco restaurado voltam, com o link). Só as pessoas com link: quem entra
  // pelo portal depende da sessão e do vínculo.
  const reviewerRows = await db
    .select({ ulid: galleryReviewers.ulid })
    .from(galleryReviewers)
    .innerJoin(galleries, eq(galleries.id, galleryReviewers.galleryId))
    .where(
      and(
        tenantScope(ctx, galleryReviewers.clientId),
        isNull(galleryReviewers.userId),
        or(
          and(isNotNull(galleryReviewers.linkRevokedAt), since(galleryReviewers.linkRevokedAt, at)),
          and(isNotNull(galleryReviewers.tokenIssuedAt), since(galleryReviewers.tokenIssuedAt, at)),
          and(isNotNull(galleries.pinChangedAt), since(galleries.pinChangedAt, at)),
        ),
      ),
    )
    .orderBy(asc(galleryReviewers.id));
  const reviewerUlid = sql<string | null>`${activityLog.properties} ->> 'reviewer_ulid'`;
  const linkActivityRows = await db
    .selectDistinct({ ulid: reviewerUlid })
    .from(activityLog)
    .innerJoin(galleries, sql`${galleries.ulid} = ${activityLog.properties} ->> 'gallery_ulid'`)
    .where(
      and(
        eq(activityLog.logName, 'Gallery'),
        inArray(activityLog.description, ['link_revoked', 'link_issued']),
        tenantScope(ctx, galleries.clientId),
        since(activityLog.createdAt, at),
        sql`${reviewerUlid} is not null`,
      ),
    );
  // As galerias encerradas depois do ponto que continuam encerradas (reativada depois foi decisão
  // da agência: fica como está).
  const closedRows = await db
    .select({ ulid: galleries.ulid })
    .from(galleries)
    .where(
      and(
        tenantScope(ctx, galleries.clientId),
        eq(galleries.status, GalleryStatus.Closed),
        isNotNull(galleries.closedAt),
        since(galleries.closedAt, at),
      ),
    )
    .orderBy(asc(galleries.id));
  // E as encerradas depois do ponto que foram excluídas depois (só rascunho ou encerrada sai): no
  // banco restaurado elas voltam no ar, com os links. A linha `closed` da auditoria guarda o ULID.
  const closedGalleryUlid = sql<string | null>`${activityLog.properties} ->> 'gallery_ulid'`;
  const closedThenDeletedRows = await db
    .selectDistinct({ ulid: closedGalleryUlid })
    .from(activityLog)
    .innerJoin(clients, sql`${clients.id} = (${activityLog.properties} ->> 'client_id')::bigint`)
    .leftJoin(galleries, sql`${galleries.ulid} = ${closedGalleryUlid}`)
    .where(
      and(
        eq(activityLog.logName, 'Gallery'),
        eq(activityLog.description, 'closed'),
        tenantScope(ctx, clients.id),
        since(activityLog.createdAt, at),
        isNull(galleries.id),
        sql`${closedGalleryUlid} is not null`,
      ),
    );
  const closedGalleries = [
    ...new Set([
      ...ulids(closedRows),
      ...closedThenDeletedRows.flatMap((row) =>
        row.ulid !== null && isPostUlid(row.ulid) ? [row.ulid] : [],
      ),
    ]),
  ];
  const galleryLinks = [
    ...new Set([
      ...ulids(reviewerRows),
      ...linkActivityRows.flatMap((row) =>
        row.ulid !== null && isPostUlid(row.ulid) ? [row.ulid] : [],
      ),
    ]),
  ];
  // Links de cobrança (Fase 4, ESPEC A.15 e H.9): emitidos ou revogados depois do ponto. O revogado
  // voltaria a abrir com o banco; o emitido some com ele (revogar o que não existe não muda nada).
  const chargeLinkRows = await db
    .select({ ulid: financeChargeLinks.ulid })
    .from(financeChargeLinks)
    .where(
      and(
        tenantScope(ctx, financeChargeLinks.clientId),
        at === null
          ? isNotNull(financeChargeLinks.revokedAt)
          : or(
              gte(financeChargeLinks.createdAt, at),
              and(isNotNull(financeChargeLinks.revokedAt), gte(financeChargeLinks.revokedAt, at)),
            ),
      ),
    )
    .orderBy(asc(financeChargeLinks.id));
  return {
    approvalLinks: ulids(approvalLinkRows),
    invitations: ulids(invitationRows),
    acceptedInvitations: ulids(acceptedRows),
    instagramAccounts: ulids(accountRows),
    cloudConnections: ulids(cloudRows),
    people: ulids(peopleRows),
    memberships: membershipRows
      .map((row) => membershipKey(row.user, row.client))
      .sort((a, b) => a.localeCompare(b)),
    roleChanges,
    galleryLinks,
    closedGalleries,
    financeChargeLinks: ulids(chargeLinkRows),
  };
}

/** Os papéis mudados da lista, para o `posts:before-restore` dizer quem (nome e papéis). */
export async function describeRoleChanges(
  keys: readonly string[],
): Promise<Array<{ ulid: string; name: string | null; from: RoleName; to: RoleName }>> {
  const changes = keys.flatMap((key) => {
    const change = parseRoleChangeKey(key);
    return change === null ? [] : [change];
  });
  const names = new Map<string, string>();
  for (const part of chunks(changes.map((change) => change.user))) {
    const rows = await getDb()
      .select({ ulid: users.ulid, name: users.name })
      .from(users)
      .where(inArray(users.ulid, part));
    for (const row of rows) {
      names.set(row.ulid, row.name);
    }
  }
  return changes.map((change) => ({
    ulid: change.user,
    name: names.get(change.user) ?? null,
    from: change.from,
    to: change.to,
  }));
}

/**
 * Quantas pessoas da lista são proprietárias no banco atual: o aviso do `posts:laravel-rollback`
 * (o SQL não desativa no Laravel o último proprietário ativo de lá).
 */
export async function ownersAmong(ulids: readonly string[]): Promise<number> {
  let total = 0;
  for (const part of chunks([...new Set(ulids.filter(isPostUlid))])) {
    const [row] = await getDb()
      .select({ total: count() })
      .from(users)
      .where(and(inArray(users.ulid, part), eq(users.role, RoleName.Owner)));
    total += row?.total ?? 0;
  }
  return total;
}

/**
 * O banco atual não tem nenhum cliente, post, galeria, orçamento, contato nem lançamento: não é o banco que esteve no ar depois do ponto
 * (servidor novo, volume recriado). Uma lista tirada dele sairia vazia e mentiria.
 */
export async function currentDatabaseIsEmpty(ctx: RequestContext): Promise<boolean> {
  // Fase 3 (ESPEC A.15): orçamentos e contatos também contam (a agência que só usa o comercial).
  const [quoteCount] = await getDb()
    .select({ total: count() })
    .from(quotes)
    .where(tenantScope(ctx, quotes.clientId));
  const [leadCount] = await getDb().select({ total: count() }).from(commercialLeads);
  const [clientCount] = await getDb()
    .select({ total: count() })
    .from(clients)
    .where(tenantScope(ctx, clients.id));
  const [postCount] = await getDb()
    .select({ total: count() })
    .from(posts)
    .where(tenantScope(ctx, posts.clientId));
  const [galleryCount] = await getDb()
    .select({ total: count() })
    .from(galleries)
    .where(tenantScope(ctx, galleries.clientId));
  // Fase 4 (ESPEC A.15): os lançamentos também contam (o a pagar da agência não tem cliente).
  const [entryCount] = await getDb()
    .select({ total: count() })
    .from(financeEntries)
    .where(or(isNull(financeEntries.clientId), tenantScope(ctx, financeEntries.clientId)));
  return (
    (clientCount?.total ?? 0) === 0 &&
    (postCount?.total ?? 0) === 0 &&
    (galleryCount?.total ?? 0) === 0 &&
    (quoteCount?.total ?? 0) === 0 &&
    (leadCount?.total ?? 0) === 0 &&
    (entryCount?.total ?? 0) === 0
  );
}

/** Quantas galerias o banco atual tem (o aviso do `posts:laravel-rollback`: elas saem do ar). */
export async function countGalleries(ctx: RequestContext): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(galleries)
    .where(tenantScope(ctx, galleries.clientId));
  return row?.total ?? 0;
}

/**
 * Conexão que não se fez ou caiu: o Postgres está parado, subindo ou desligando (no Docker, o
 * nome `postgres` nem resolve com o serviço parado). O banco pode estar inteiro: suba e rode de
 * novo — nunca "siga sem a lista".
 */
const DOWN_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  '57P01',
  '57P02',
  '57P03',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
]);

/**
 * O Postgres respondeu e o banco do webapp não existe (`3D000`) ou não tem as tabelas (`42P01`:
 * volume recriado, banco recriado sem as migrations) — o banco antigo se perdeu. Senha errada não
 * entra: é o `.env` errado (cai no erro genérico, que manda conferir o banco).
 */
const MISSING_CODES = new Set(['3D000', '42P01']);

export type DatabaseFailure = 'down' | 'missing';

/**
 * Por que o banco atual não abre: `down` (o Postgres não respondeu — parado, subindo) ou `missing`
 * (respondeu, e o banco ou as tabelas não existem); `null` para qualquer outro erro. Procura o
 * código no erro e nas causas (o Drizzle embrulha o do `pg`).
 */
export function databaseFailure(error: unknown): DatabaseFailure | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    const { code } = current as { code?: unknown };
    if (typeof code === 'string' && MISSING_CODES.has(code)) {
      return 'missing';
    }
    if (typeof code === 'string' && DOWN_CODES.has(code)) {
      return 'down';
    }
    if (/Connection terminated|timeout exceeded when trying to connect/i.test(current.message)) {
      return 'down';
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/**
 * O worker bateu há menos de `WORKER_STALE_MINUTES` (a mesma regra do importador): ligado, ele
 * publicaria e mudaria posts enquanto a lista é feita ou aplicada. `null` quando pode seguir; senão,
 * o último batimento e o horário a partir do qual o comando aceita.
 */
export async function recentWorkerHeartbeat(
  now: Date,
): Promise<{ last: Date; retryAt: Date } | null> {
  const last = (await readHeartbeat())?.lastRunAt ?? null;
  const staleMs = WORKER_STALE_MINUTES * 60_000;
  if (last === null || now.getTime() - last.getTime() >= staleMs) {
    return null;
  }
  return { last, retryAt: new Date(last.getTime() + staleMs) };
}

export {
  CLI_RUN,
  discardRestoreList,
  RESTORE_LIST_PATH,
  type ReadListResult,
  type RestoreListState,
  readRestoreList,
  restoreInvalidMessage,
  restoreListArg,
  restoreListState,
  restorePendingMessage,
  type SavedRestoreList,
  type StoredRestoreList,
  saveRestoreList,
  shellArg,
} from './restore-list';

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

export type ClientGuardResult =
  | { kind: 'erased'; ulid: string; name: string; files: number; people: number }
  | { kind: 'missing'; ulid: string };

/**
 * Refaz a exclusão definitiva (LGPD) de um cliente que voltou com o banco: o mesmo núcleo da tela
 * e do `cli clients:erase` (`eraseClient`: transação, pessoas só dele, auditoria, depois os
 * arquivos), autorizado pela policy com o contexto de sistema. Também o arquivado. Cliente que não
 * existe no banco restaurado (criado depois do ponto, ou já excluído) → `missing`.
 */
export async function reEraseClient(
  ctx: RequestContext,
  clientUlid: string,
  logger?: Logger,
): Promise<ClientGuardResult> {
  const ulid = clientUlid.toUpperCase();
  try {
    const client = await findClientByUlidWithArchived(ulid);
    assertCan(ctx, clientPolicy, 'delete', client);
    const result = await eraseClient(client.id, {
      causerId: null,
      ...(logger ? { logger } : {}),
      financeActor: financeActor(ctx, FinanceEventSource.Restauracao),
    });
    return { kind: 'erased', ulid, name: result.name, files: result.files, people: result.people };
  } catch (error) {
    if (error instanceof NotFoundError) {
      return { kind: 'missing', ulid };
    }
    throw error;
  }
}

export interface RevocationResult {
  /** Quantos de cada tipo foram retirados de novo (os que já estavam retirados não contam). */
  approvalLinks: number;
  invitations: number;
  acceptedInvitations: number;
  instagramAccounts: number;
  cloudConnections: number;
  people: number;
  memberships: number;
  /** Links de galeria desativados de novo (Fase 2). */
  galleryLinks: number;
  /** Galerias encerradas de novo (Fase 2). */
  closedGalleries: number;
  /** Links de cobrança desativados de novo (Fase 4). */
  financeChargeLinks: number;
  /** Proprietários que a lista desativaria e ficaram ativos: seriam os últimos ativos. */
  keptOwners: number;
  /**
   * Itens da lista (links, convites, contas, nuvens, pessoas) que não existem no banco restaurado:
   * criados depois do ponto, saíram com o banco — nada a retirar neles.
   */
  missing: number;
  /** Das ausentes, as pessoas: entraram depois do ponto (o convite delas é revogado). */
  missingPeople: number;
  /**
   * Rebaixamentos de papel reaplicados ("Mudar papel": o papel global, os vínculos, os links do
   * aprovador que deixou de ser e o registro `role_changed`).
   */
  roleChanges: number;
  /**
   * Papéis da lista que não foram reaplicados, a refazer pela tela: a promoção (o banco restaurado
   * dá menos acesso; quem ainda deve ter o papel maior o recebe de novo pela tela) e o rebaixamento
   * do último proprietário ativo.
   */
  rolesToRedo: Array<{
    ulid: string;
    name: string;
    /** O papel no banco restaurado. */
    current: RoleName;
    /** O papel que a pessoa tinha depois do ponto. */
    wanted: RoleName;
    reason: 'promotion' | 'lastOwner';
  }>;
  /** Sessões encerradas (todas: as do banco restaurado são as da hora do ponto). */
  sessions: number;
}

/** Em lotes: um `IN` com milhares de ULIDs passaria do limite de parâmetros do Postgres. */
const CHUNK = 1000;
function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < list.length; index += CHUNK) {
    out.push(list.slice(index, index + CHUNK));
  }
  return out;
}

/**
 * Retira de novo, no banco restaurado (ou reimportado), os acessos que tinham sido retirados
 * depois do ponto (`RevokedAccess`), cada um com a policy da tela e o contexto de sistema, numa
 * transação só: revoga os links e os convites (também os aceitos depois do ponto, pendentes de
 * novo), desconecta as contas do Instagram (exclusão e token apagado, auditadas como o
 * "Desconectar") e as conexões de nuvem (token apagado, `revoked`), desativa as pessoas (auditado;
 * nunca o último proprietário ativo) e remove os acessos a cliente (registrado como o "Remover
 * acesso"). Por fim encerra **todas** as sessões: as do banco restaurado são as da hora do ponto (a
 * de quem saiu ou foi desativado depois voltaria a valer), e todos entram de novo. O que não existe
 * no banco restaurado (criado depois do ponto) fica de fora e é contado (`missing`).
 */
export async function reapplyRevocations(
  ctx: RequestContext,
  revoked: RevokedAccess,
  now: Date,
): Promise<RevocationResult> {
  return withTransaction(async (tx) => {
    const result: RevocationResult = {
      approvalLinks: 0,
      invitations: 0,
      acceptedInvitations: 0,
      instagramAccounts: 0,
      cloudConnections: 0,
      people: 0,
      memberships: 0,
      galleryLinks: 0,
      closedGalleries: 0,
      financeChargeLinks: 0,
      keptOwners: 0,
      missing: 0,
      missingPeople: 0,
      roleChanges: 0,
      rolesToRedo: [],
      sessions: 0,
    };
    const valid = (list: readonly string[]) => [
      ...new Set(list.map((ulid) => ulid.toUpperCase()).filter(isPostUlid)),
    ];

    // A ordem das travas da tela (ARQUITETURA §21): a trava dos proprietários (a do "Desativar" e
    // do "Mudar papel"), as pessoas, os acessos a cliente e só então os links — o "Remover acesso"
    // e o "Desativar" travam a pessoa ou o acesso antes de revogar os links dela. Com os links
    // primeiro, uma tela no ar ao mesmo tempo (o web ligado antes da hora) caía em impasse.
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_GUARD_LOCK})`);

    const people: Array<typeof users.$inferSelect> = [];
    for (const part of chunks(valid(revoked.people))) {
      const rows = await tx.select().from(users).where(inArray(users.ulid, part)).for('update');
      result.missingPeople += part.length - rows.length;
      result.missing += part.length - rows.length;
      people.push(...rows.filter((row) => row.isActive));
    }
    if (people.some((person) => person.role === RoleName.Owner)) {
      // Nunca o último proprietário ativo (a mesma regra do "Desativar"): no banco restaurado, quem
      // desativou o dono pode nem existir (criado depois do ponto).
      const [otherOwner] = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            eq(users.isActive, true),
            eq(users.role, RoleName.Owner),
            isNull(users.deletedAt),
            people.length > 0
              ? sql`${users.id} not in (${sql.join(
                  people.map((person) => sql`${person.id}`),
                  sql`, `,
                )})`
              : undefined,
          ),
        )
        .limit(1);
      if (otherOwner === undefined) {
        const owners = people.filter((person) => person.role === RoleName.Owner);
        result.keptOwners = owners.length;
        people.splice(0, people.length, ...people.filter((p) => p.role !== RoleName.Owner));
      }
    }
    for (const person of people) {
      assertCan(ctx, userPolicy, 'update', {
        id: person.id,
        type: person.type,
        clientIds: await linkedClientIds(person.id, tx),
      });
      const [after] = await tx
        .update(users)
        .set({ isActive: false })
        .where(eq(users.id, person.id))
        .returning();
      await auditModelChange(
        {
          model: 'User',
          event: 'updated',
          subjectId: person.id,
          before: person,
          after,
          causer: ctx,
        },
        tx,
      );
      result.people += 1;
    }

    // Os papéis mudados depois do ponto, pela regra do "Mudar papel": o rebaixamento volta; a
    // promoção e o rebaixamento do último proprietário ativo ficam para a tela (`rolesToRedo`).
    for (const key of new Set(revoked.roleChanges)) {
      const change = parseRoleChangeKey(key);
      if (change === null) {
        continue;
      }
      const [person] = await tx
        .select()
        .from(users)
        .where(and(eq(users.ulid, change.user), isNull(users.deletedAt)))
        .limit(1)
        .for('update');
      if (person === undefined) {
        result.missingPeople += 1;
        result.missing += 1;
        continue;
      }
      const current = person.role;
      if (current === null || current === change.to) {
        continue;
      }
      if (!isRoleDemotion(current, change.to)) {
        result.rolesToRedo.push({
          ulid: person.ulid,
          name: person.name,
          current,
          wanted: change.to,
          reason: 'promotion',
        });
        continue;
      }
      if (current === RoleName.Owner && person.isActive) {
        const [otherOwner] = await tx
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              sql`${users.id} <> ${person.id}`,
              eq(users.isActive, true),
              eq(users.role, RoleName.Owner),
              isNull(users.deletedAt),
            ),
          )
          .limit(1);
        if (otherOwner === undefined) {
          result.rolesToRedo.push({
            ulid: person.ulid,
            name: person.name,
            current,
            wanted: change.to,
            reason: 'lastOwner',
          });
          continue;
        }
      }
      assertCan(ctx, userPolicy, 'update', {
        id: person.id,
        type: person.type,
        clientIds: await linkedClientIds(person.id, tx),
      });
      await tx.update(users).set({ role: change.to }).where(eq(users.id, person.id));
      const linked = await tx
        .update(clientUser)
        .set({ role: change.to })
        .where(eq(clientUser.userId, person.id))
        .returning({ clientId: clientUser.clientId });
      if (current === RoleName.ClientAdmin) {
        await revokePublicLinksOfEmail(tx, {
          email: person.email,
          clientIds: linked.map((row) => row.clientId),
          now,
        });
      }
      await recordActivity(
        {
          logName: 'User',
          description: 'Papel alterado',
          event: 'role_changed',
          subject: { type: MorphType.User, id: person.id },
          causerId: null,
          properties: { attributes: { role: change.to }, old: { role: current } },
        },
        tx,
      );
      result.roleChanges += 1;
    }

    for (const key of new Set(revoked.memberships)) {
      const pair = parseMembershipKey(key);
      if (pair === null) {
        continue;
      }
      const [row] = await tx
        .select({ id: clientUser.id, role: clientUser.role, userId: users.id, client: clients })
        .from(clientUser)
        .innerJoin(users, eq(users.id, clientUser.userId))
        .innerJoin(clients, eq(clients.id, clientUser.clientId))
        .where(
          and(
            eq(users.ulid, pair.user),
            eq(clients.ulid, pair.client),
            tenantScope(ctx, clients.id),
          ),
        )
        .limit(1)
        .for('update');
      if (row === undefined) {
        continue;
      }
      assertCan(ctx, clientPolicy, 'manageTeam', row.client);
      await tx.delete(clientUser).where(eq(clientUser.id, row.id));
      await recordActivity(
        {
          logName: 'Client',
          description: 'Acesso ao cliente removido',
          event: 'member_removed',
          subject: { type: MorphType.Client, id: row.client.id },
          causerId: null,
          properties: { user_id: row.userId, role: row.role },
        },
        tx,
      );
      result.memberships += 1;
    }

    for (const part of chunks(valid(revoked.approvalLinks))) {
      const rows = await tx
        .select()
        .from(approvalLinks)
        .where(and(inArray(approvalLinks.ulid, part), tenantScope(ctx, approvalLinks.clientId)))
        .for('update');
      for (const row of rows) {
        assertCan(ctx, approvalLinkPolicy, 'revoke', row);
      }
      const ids = rows.filter((row) => row.revokedAt === null).map((row) => row.id);
      if (ids.length > 0) {
        await tx
          .update(approvalLinks)
          .set({ revokedAt: now })
          .where(inArray(approvalLinks.id, ids));
      }
      result.approvalLinks += ids.length;
      result.missing += part.length - rows.length;
    }

    // Galerias (Fase 2, ESPEC A.15), na ordem dos casos de uso delas (galeria → pessoa): as
    // encerradas depois do ponto voltam a ser encerradas (o motivo: a validade, se já passou; senão
    // a agência), e os links desativados, reemitidos ou com o PIN trocado são desativados de novo
    // (a pessoa recebe outro pela tela, "Reemitir link").
    const galleryIds = new Set<number>();
    const closedUlids = new Set(valid(revoked.closedGalleries));
    const reviewerTargets: Array<typeof galleryReviewers.$inferSelect> = [];
    for (const part of chunks(valid(revoked.galleryLinks))) {
      const rows = await tx
        .select()
        .from(galleryReviewers)
        .where(
          and(inArray(galleryReviewers.ulid, part), tenantScope(ctx, galleryReviewers.clientId)),
        );
      result.missing += part.length - rows.length;
      for (const row of rows) {
        galleryIds.add(row.galleryId);
        reviewerTargets.push(row);
      }
    }
    const closedTargets: Array<typeof galleries.$inferSelect> = [];
    for (const part of chunks([...closedUlids])) {
      const rows = await tx
        .select()
        .from(galleries)
        .where(and(inArray(galleries.ulid, part), tenantScope(ctx, galleries.clientId)));
      result.missing += part.length - rows.length;
      for (const row of rows) {
        galleryIds.add(row.id);
        closedTargets.push(row);
      }
    }
    const lockedGalleries = new Map<number, typeof galleries.$inferSelect>();
    for (const part of chunks([...galleryIds].sort((a, b) => a - b))) {
      const rows = await tx
        .select()
        .from(galleries)
        .where(inArray(galleries.id, part))
        .orderBy(asc(galleries.id))
        .for('no key update');
      for (const row of rows) {
        lockedGalleries.set(row.id, row);
      }
    }
    for (const target of closedTargets) {
      const before = lockedGalleries.get(target.id);
      if (before === undefined) {
        continue;
      }
      assertCan(ctx, galleryPolicy, 'share', before);
      if (!GalleryStatus.isLive(before.status)) {
        continue;
      }
      const after = await transitionGallery(tx, before, GalleryStatus.Closed, {
        statusBeforeClose: before.status,
        closedAt: now,
        closedReason:
          before.expiresAt !== null && before.expiresAt.getTime() <= now.getTime()
            ? GalleryClosedReason.Expired
            : GalleryClosedReason.Agency,
      });
      lockedGalleries.set(after.id, after);
      await recordGalleryEvent(tx, {
        gallery: after,
        kind: GalleryEventKind.Closed,
        details: { reason: 'restore' },
      });
      await recordGalleryActivity(tx, {
        ctx,
        gallery: after,
        description: 'closed',
        properties: { reason: 'restore' },
      });
      result.closedGalleries += 1;
    }
    for (const part of chunks(
      [...reviewerTargets].sort((a, b) => a.id - b.id).map((row) => row.id),
    )) {
      const rows = await tx
        .select()
        .from(galleryReviewers)
        .where(inArray(galleryReviewers.id, part))
        .orderBy(asc(galleryReviewers.id))
        .for('update');
      for (const row of rows) {
        const gallery = lockedGalleries.get(row.galleryId);
        if (gallery === undefined) {
          continue;
        }
        assertCan(ctx, galleryReviewerPolicy, 'update', { gallery });
        if (row.userId !== null || row.tokenHash === null || row.linkRevokedAt !== null) {
          continue;
        }
        await tx
          .update(galleryReviewers)
          .set({ linkRevokedAt: now, linkRevokedBy: null, updatedAt: now })
          .where(eq(galleryReviewers.id, row.id));
        await recordGalleryEvent(tx, {
          gallery,
          kind: GalleryEventKind.LinkRevoked,
          reviewerId: row.id,
          details: { reason: 'restore' },
        });
        await recordGalleryActivity(tx, {
          ctx,
          gallery,
          description: 'link_revoked',
          properties: { reviewer_ulid: row.ulid, reason: 'restore' },
        });
        result.galleryLinks += 1;
      }
    }

    // Links de cobrança (Fase 4, ESPEC A.15 e H.9), na ordem do "Revogar links" da folha Cobrar
    // (título → link): os emitidos ou revogados depois do ponto que voltaram válidos são desativados
    // de novo (`restore`; a agência reenvia pela folha). O vencido não abre: fica como está.
    const chargeTargets: Array<typeof financeChargeLinks.$inferSelect> = [];
    for (const part of chunks(valid(revokedOf(revoked, 'financeChargeLinks')))) {
      const rows = await tx
        .select()
        .from(financeChargeLinks)
        .where(
          and(
            inArray(financeChargeLinks.ulid, part),
            tenantScope(ctx, financeChargeLinks.clientId),
          ),
        );
      result.missing += part.length - rows.length;
      chargeTargets.push(...rows);
    }
    const chargeEntryIds = [...new Set(chargeTargets.map((row) => row.entryId))].sort(
      (a, b) => a - b,
    );
    for (const part of chunks(chargeEntryIds)) {
      await tx
        .select({ id: financeEntries.id })
        .from(financeEntries)
        .where(inArray(financeEntries.id, part))
        .orderBy(asc(financeEntries.id))
        .for('update');
    }
    for (const part of chunks(
      [...chargeTargets].sort((a, b) => a.id - b.id).map((row) => row.id),
    )) {
      const rows = await tx
        .select()
        .from(financeChargeLinks)
        .where(inArray(financeChargeLinks.id, part))
        .orderBy(asc(financeChargeLinks.id))
        .for('update');
      for (const row of rows) {
        assertCan(ctx, financeChargeLinkPolicy, 'revoke', row);
      }
      const ids = rows
        .filter((row) => row.revokedAt === null && row.expiresAt.getTime() > now.getTime())
        .map((row) => row.id);
      if (ids.length > 0) {
        await tx
          .update(financeChargeLinks)
          .set({
            revokedAt: now,
            revokedReason: FinanceChargeLinkRevokedReason.Restore,
            revokedBy: null,
            updatedAt: now,
          })
          .where(inArray(financeChargeLinks.id, ids));
      }
      result.financeChargeLinks += ids.length;
    }

    // O revogado e o aceito depois do ponto: no banco restaurado, os dois estão pendentes (o aceito
    // perdeu a conta que criou) — revogados. O que já está aceito ali (antes do ponto) fica.
    for (const kind of ['invitations', 'acceptedInvitations'] as const) {
      for (const part of chunks(valid(revoked[kind]))) {
        const rows = await tx
          .select()
          .from(invitations)
          .where(
            and(
              inArray(invitations.ulid, part),
              or(isNull(invitations.clientId), tenantScope(ctx, invitations.clientId)),
            ),
          )
          .for('update');
        for (const row of rows) {
          assertCan(ctx, invitationPolicy, 'revoke', row);
        }
        const ids = rows
          .filter((row) => row.revokedAt === null && row.acceptedAt === null)
          .map((row) => row.id);
        if (ids.length > 0) {
          await tx.update(invitations).set({ revokedAt: now }).where(inArray(invitations.id, ids));
        }
        result[kind] += ids.length;
        result.missing += part.length - rows.length;
      }
    }

    for (const part of chunks(valid(revoked.instagramAccounts))) {
      const rows = await tx
        .select()
        .from(socialAccounts)
        .where(and(inArray(socialAccounts.ulid, part), tenantScope(ctx, socialAccounts.clientId)))
        .for('update');
      result.missing += part.length - rows.length;
      for (const row of rows) {
        assertCan(ctx, socialAccountPolicy, 'delete', row);
        if (row.deletedAt !== null && row.accessToken === null && row.refreshToken === null) {
          continue;
        }
        await tx
          .update(socialAccounts)
          .set({
            deletedAt: row.deletedAt ?? now,
            accessToken: null,
            refreshToken: null,
            updatedAt: now,
          })
          .where(eq(socialAccounts.id, row.id));
        await auditModelChange(
          { model: 'SocialAccount', event: 'deleted', subjectId: row.id, before: row, causer: ctx },
          tx,
        );
        result.instagramAccounts += 1;
      }
    }

    for (const part of chunks(valid(revoked.cloudConnections))) {
      const rows = await tx
        .select()
        .from(cloudConnections)
        .where(
          and(
            inArray(cloudConnections.ulid, part),
            isNotNull(cloudConnections.clientId),
            tenantScope(ctx, cloudConnections.clientId),
          ),
        )
        .for('update');
      result.missing += part.length - rows.length;
      for (const row of rows) {
        // Só as conexões de cliente (a tela desconecta só elas: a da agência não tem "Desconectar").
        assertCan(ctx, cloudConnectionPolicy, 'delete', { ...row, clientId: row.clientId ?? 0 });
        if (
          row.status === ConnectionStatus.Revoked &&
          row.accessToken === null &&
          row.refreshToken === null
        ) {
          continue;
        }
        const [after] = await tx
          .update(cloudConnections)
          .set({
            accessToken: null,
            refreshToken: null,
            tokenExpiresAt: null,
            status: ConnectionStatus.Revoked,
            lastError: CLOUD_MESSAGES.disconnectedLastError,
            updatedAt: now,
          })
          .where(eq(cloudConnections.id, row.id))
          .returning();
        await auditModelChange(
          {
            model: 'CloudConnection',
            event: 'updated',
            subjectId: row.id,
            before: row,
            after,
            causer: ctx,
          },
          tx,
        );
        result.cloudConnections += 1;
      }
    }

    const ended = await tx.delete(sessions).returning({ id: sessions.id });
    result.sessions = ended.length;
    return result;
  });
}

export interface AppliedRestoreList {
  posts: GuardResult[];
  clients: ClientGuardResult[];
  /** `null` quando algum post estava travado (nada além dos posts foi aplicado: rode de novo). */
  revocations: RevocationResult | null;
  /** O comercial (Fase 3): numeração, links revogados e documentos marcados; `null` com post travado. */
  commercial: AppliedCommercialRestore | null;
  /** O financeiro (Fase 4): títulos recebidos, criados e estornados depois do ponto; `null` com post travado. */
  finance: AppliedFinanceRestore | null;
}

/**
 * Aplica a lista ao banco restaurado: primeiro os publicados (e cancelados), depois os alterados,
 * a exclusão dos clientes e, por fim, os acessos retirados e as sessões. Com algum post travado, a
 * lista continua guardada (rode de novo) e o resto espera; senão, marca a aplicação (rodar outra
 * vez só confirma: tudo já está seguro).
 */
export async function applyRestoreList(
  ctx: RequestContext,
  list: StoredRestoreList,
  now: Date,
  logger?: Logger,
): Promise<AppliedRestoreList> {
  const results: GuardResult[] = [];
  for (const ulid of list.published) {
    results.push(await protectPost(ctx, { postUlid: ulid, group: 'published' }, now));
  }
  for (const ulid of list.changed) {
    if (!list.published.includes(ulid)) {
      results.push(await protectPost(ctx, { postUlid: ulid, group: 'changed' }, now));
    }
  }
  if (results.some((result) => result.kind === 'locked')) {
    return { posts: results, clients: [], revocations: null, commercial: null, finance: null };
  }
  const erased: ClientGuardResult[] = [];
  for (const ulid of list.erasedClients) {
    erased.push(await reEraseClient(ctx, ulid, logger));
  }
  const revocations = await reapplyRevocations(ctx, list.revoked, now);
  // Comercial (Fase 3, ESPEC A.15): depois dos clientes (os excluídos de novo levam os documentos).
  const commercial = await applyCommercialRestore(list, list.pointLabel, now);
  // Financeiro (Fase 4, ESPEC A.15 e H.9): os links da lista já foram desativados; aqui a régua dos
  // títulos recebidos depois do ponto (a numeração `receivable` subiu com a seção `sequences`).
  const finance = await applyFinanceRestore(list, now);
  await writeRestoreList({ ...list, appliedAt: now.toISOString() });
  return { posts: results, clients: erased, revocations, commercial, finance };
}

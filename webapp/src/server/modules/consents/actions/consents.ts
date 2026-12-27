import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { auditWebappChange } from '@/server/audit/webapp';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, imageConsentPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import { imageConsentPostTakedowns, imageConsents, MorphType, posts } from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientForForm } from '@/server/modules/clients/queries';
import { getStorage } from '@/server/storage';
import { CONSENT_MESSAGES, consentFileDirectory, withdrawSummary } from '@/shared/rules/consents';
import {
  consentCreateSchema,
  consentDeleteSchema,
  consentRevokeSchema,
  consentTakedownSchema,
  consentUpdateSchema,
} from '@/shared/schemas/consents';
import { consentInUse } from '../files';
import {
  type ConsentNoticeCounts,
  type ConsentRecipient,
  consentManagersOf,
  recordConsentNotifications,
  sendConsentNotices,
} from '../notify';
import {
  type ClientBasics,
  clientBasicsOf,
  clientToday,
  consentAuditRow,
  findConsentByUlid,
  type ImageConsentRow,
  lockConsentById,
  lockMedia,
  mediaIdsOfConsent,
  pendingTakedownPostIds,
  postIdsUsingMedia,
  statusOf,
} from '../records';
import {
  lockUsage,
  UsageChangedError,
  type WithdrawResult,
  withdrawPostsForMedia,
  withUsageRetries,
} from '../withdraw';

/**
 * Termo de autorização de imagem — cadastrar, editar, revogar, excluir e registrar a retirada de um
 * post publicado (ESPEC-FASE-5, C.4, CFM-D11 a CFM-D14 e revisão adversarial; trilha C1). Forma de
 * sempre: `(ctx, input)` → Zod → policy → transação → auditoria (`ImageConsent`: nunca nome nem
 * finalidade). Termo por ULID sem escopo: de outro cliente → 403 pela policy; malformado ou
 * inexistente → 404.
 *
 * Travas (A.8): `posts → media_assets → image_consents → image_consent_media`. Revogar e excluir
 * leem sem trava as mídias do termo e os posts que as usam, travam os posts e as mídias (a mídia em
 * `FOR UPDATE` segura qualquer `post_media` novo até o commit) e depois o termo; com uso novo no meio,
 * refazem sozinhos até 3 vezes antes do 409 (`withUsageRetries`).
 */

const log = createLogger({ component: 'consents' });

function sameIds(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

async function activeClientOf(db: DbOrTx, clientId: number): Promise<ClientBasics> {
  const client = await clientBasicsOf(db, clientId);
  if (client === null || client.archived) {
    throw new NotFoundError(CONSENT_MESSAGES.clientArchived);
  }
  return client;
}

/** Cliente do termo, também o arquivado (revogar, excluir e registrar retirada valem nele). */
async function anyClientOf(db: DbOrTx, clientId: number): Promise<ClientBasics> {
  const client = await clientBasicsOf(db, clientId);
  if (client === null) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  return client;
}

// ---------------------------------------------------------------------------
// Cadastrar e editar

export interface SavedConsent {
  consent: ImageConsentRow;
  clientUlid: string;
  message: string;
}

/**
 * "Cadastrar autorização" (C.4): `consents.manage` global antes de ler o resto, cliente da lista
 * (não arquivado, 422 no campo), alcance do cliente e `consents.manage` nele; assinatura não depois
 * de hoje no fuso do cliente; nomes cifrados (`encryptSecret`). Nasce "Incompleta": o arquivo vem
 * depois pela porta de anexos.
 */
export async function createImageConsent(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<SavedConsent> {
  const actor = requireContextUser(ctx);
  assertCan(ctx, imageConsentPolicy, 'create');
  const data = parseInput(consentCreateSchema, input);
  return withTransaction(async (tx) => {
    const found = await findClientForForm(
      data.clientUlid,
      'clientUlid',
      CONSENT_MESSAGES.client,
      tx,
    );
    assertCan(ctx, clientPolicy, 'view', found);
    assertCan(ctx, imageConsentPolicy, 'create', { clientId: found.id });
    const client = await activeClientOf(tx, found.id);
    if (data.signedOn > clientToday(client, now)) {
      throw ValidationError.field('signedOn', CONSENT_MESSAGES.signedOnFuture);
    }
    const [consent] = await tx
      .insert(imageConsents)
      .values({
        clientId: client.id,
        subjectKind: data.subjectKind,
        subjectNameEncrypted: encryptSecret(data.subjectName),
        subjectIsMinor: data.subjectIsMinor,
        guardianNameEncrypted: data.guardianName === null ? null : encryptSecret(data.guardianName),
        purpose: data.purpose,
        channels: data.channels,
        signedOn: data.signedOn,
        validUntil: data.validUntil,
        createdBy: actor.id,
      })
      .returning();
    if (consent === undefined) {
      throw new Error('A autorização não foi gravada.');
    }
    await auditWebappChange(tx, {
      model: 'ImageConsent',
      event: 'created',
      subjectId: consent.id,
      clientId: client.id,
      before: null,
      after: consentAuditRow(consent),
      causer: ctx,
    });
    return { consent, clientUlid: client.ulid, message: CONSENT_MESSAGES.created };
  });
}

function sameChannels(a: readonly string[], b: readonly string[]): boolean {
  const left = [...new Set(a)].sort();
  const right = [...new Set(b)].sort();
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Editar o termo (C.4, CFM-D12): `consents.manage` no cliente, cliente não arquivado. Revogado não
 * muda (409). Em uso (ligado a mídia que está em algum post), finalidade, canais e datas não mudam
 * (409 "Esta autorização já está em uso. Para mudar, revogue e cadastre outra."); nome, responsável,
 * tipo e menor de idade podem ser corrigidos. Trava as mídias do termo (`FOR UPDATE`: nenhum post
 * novo entra no meio) e depois o termo.
 */
export async function updateImageConsent(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<SavedConsent> {
  requireContextUser(ctx);
  const data = parseInput(consentUpdateSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'update', found);
  const client = await activeClientOf(getDb(), found.clientId);
  if (data.signedOn > clientToday(client, now)) {
    throw ValidationError.field('signedOn', CONSENT_MESSAGES.signedOnFuture);
  }
  return withUsageRetries(
    (db) => mediaIdsOfConsent(db, found.id),
    async (tx, mediaIds) => {
      await lockMedia(tx, mediaIds);
      const before = await lockConsentById(tx, found.id);
      assertCan(ctx, imageConsentPolicy, 'update', before);
      if (!sameIds(await mediaIdsOfConsent(tx, before.id), mediaIds)) {
        throw new UsageChangedError();
      }
      if (before.revokedAt !== null) {
        throw new ConflictError(CONSENT_MESSAGES.revokedCannotChange, { code: 'consent_revoked' });
      }
      const termsChanged =
        before.purpose !== data.purpose ||
        !sameChannels(before.channels, data.channels) ||
        before.signedOn !== data.signedOn ||
        before.validUntil !== data.validUntil;
      if (termsChanged && (await consentInUse(tx, before.id))) {
        throw new ConflictError(CONSENT_MESSAGES.inUse, { code: 'consent_in_use' });
      }
      const [after] = await tx
        .update(imageConsents)
        .set({
          subjectKind: data.subjectKind,
          subjectNameEncrypted: encryptSecret(data.subjectName),
          subjectIsMinor: data.subjectIsMinor,
          guardianNameEncrypted:
            data.guardianName === null ? null : encryptSecret(data.guardianName),
          purpose: data.purpose,
          channels: data.channels,
          signedOn: data.signedOn,
          validUntil: data.validUntil,
          // A validade mudou: o aviso e o vencimento da rotina valem para a data nova.
          ...(before.validUntil !== data.validUntil
            ? { expiryWarnedAt: null, expiredProcessedAt: null }
            : {}),
          updatedAt: now,
        })
        .where(eq(imageConsents.id, before.id))
        .returning();
      if (after === undefined) {
        throw new NotFoundError(CONSENT_MESSAGES.notFound);
      }
      await auditWebappChange(tx, {
        model: 'ImageConsent',
        event: 'updated',
        subjectId: after.id,
        clientId: after.clientId,
        before: consentAuditRow(before),
        after: consentAuditRow(after),
        causer: ctx,
      });
      return { consent: after, clientUlid: client.ulid, message: CONSENT_MESSAGES.updated };
    },
    CONSENT_MESSAGES.updateRaced,
  );
}

// ---------------------------------------------------------------------------
// Revogar e excluir

interface ConsentUsage {
  mediaIds: number[];
  postIds: number[];
}

async function readUsage(db: DbOrTx, consentId: number): Promise<ConsentUsage> {
  const mediaIds = await mediaIdsOfConsent(db, consentId);
  return { mediaIds, postIds: await postIdsUsingMedia(db, mediaIds) };
}

/**
 * Trava o uso do termo na ordem global (posts → mídias → termo) e confere que a lista de mídias
 * ligadas não mudou desde a leitura sem trava (`UsageChangedError` refaz do começo).
 */
async function lockConsentUsage(
  tx: Transaction,
  consentId: number,
  usage: ConsentUsage,
): Promise<{ consent: ImageConsentRow; posts: Awaited<ReturnType<typeof lockUsage>>['posts'] }> {
  const locked = await lockUsage(tx, usage.mediaIds, usage.postIds);
  const consent = await lockConsentById(tx, consentId);
  if (!sameIds(await mediaIdsOfConsent(tx, consentId), usage.mediaIds)) {
    throw new UsageChangedError();
  }
  return { consent, posts: locked.posts };
}

export interface ConsentWithdrawOutcome {
  consentUlid: string;
  clientUlid: string;
  withdrawn: WithdrawResult;
  takedownCount: number;
  message: string;
}

function outcomeMessage(base: string, withdrawn: WithdrawResult, takedownCount: number): string {
  const summary = withdrawSummary({
    drafted: withdrawn.drafted,
    takedown: takedownCount,
    publishing: withdrawn.publishing,
  });
  return summary === null ? base : `${base} ${summary}`;
}

/**
 * Núcleo da revogação, com o termo e os posts já travados (também a guarda de restauração usa).
 * Grava `revoked_at`/`revoked_by`/motivo, tira os posts do fluxo (`withdrawPostsForMedia`) e devolve
 * as contagens. Revogado de novo → 409.
 */
export async function revokeLockedConsent(
  tx: Transaction,
  ctx: RequestContext,
  locked: { consent: ImageConsentRow; posts: Awaited<ReturnType<typeof lockUsage>>['posts'] },
  note: string | null,
  now: Date,
): Promise<{ after: ImageConsentRow; withdrawn: WithdrawResult; takedownCount: number }> {
  const before = locked.consent;
  if (before.revokedAt !== null) {
    throw new ConflictError(CONSENT_MESSAGES.alreadyRevoked, { code: 'consent_revoked' });
  }
  const [after] = await tx
    .update(imageConsents)
    .set({
      revokedAt: now,
      revokedBy: ctx.user?.id ?? null,
      revocationNote: note,
      updatedAt: now,
    })
    .where(eq(imageConsents.id, before.id))
    .returning();
  if (after === undefined) {
    throw new NotFoundError(CONSENT_MESSAGES.notFound);
  }
  const withdrawn = await withdrawPostsForMedia(tx, ctx, locked.posts, 'revoked', now);
  const takedownCount = (await pendingTakedownPostIds(tx, after.id)).length;
  await auditWebappChange(tx, {
    model: 'ImageConsent',
    event: 'updated',
    subjectId: after.id,
    clientId: after.clientId,
    before: consentAuditRow(before),
    after: consentAuditRow(after),
    causer: ctx,
  });
  return { after, withdrawn, takedownCount };
}

/**
 * "Revogar" (C.4, CFM-D13): `consents.manage` no cliente (também o arquivado). Posts em revisão,
 * aguardando, aprovados, agendados e com falha voltam a rascunho; os publicados vão para a lista de
 * retirada à mão. Notificação e e-mail para quem cuida das autorizações do cliente (menos quem
 * revogou), nunca com nome de pessoa.
 */
export async function revokeImageConsent(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ConsentWithdrawOutcome> {
  const actor = requireContextUser(ctx);
  const data = parseInput(consentRevokeSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'revoke', found);
  const client = await anyClientOf(getDb(), found.clientId);

  let recipients: ConsentRecipient[] = [];
  let counts: ConsentNoticeCounts = { postCount: 0, takedownCount: 0, validUntil: null };
  const result = await withUsageRetries(
    (db) => readUsage(db, found.id),
    async (tx, usage) => {
      const locked = await lockConsentUsage(tx, found.id, usage);
      assertCan(ctx, imageConsentPolicy, 'revoke', locked.consent);
      const revoked = await revokeLockedConsent(tx, ctx, locked, data.note, now);
      recipients = (await consentManagersOf(tx, client.id)).filter(
        (person) => person.id !== actor.id,
      );
      counts = {
        postCount: revoked.withdrawn.drafted,
        takedownCount: revoked.takedownCount,
        validUntil: null,
      };
      await recordConsentNotifications(
        tx,
        'revoked',
        recipients,
        { client: { ulid: client.ulid, name: client.name }, consentUlid: found.ulid },
        counts,
      );
      return revoked;
    },
    CONSENT_MESSAGES.revokeRaced,
  );
  await sendConsentNotices(
    'revoked',
    recipients,
    { client: { ulid: client.ulid, name: client.name }, consentUlid: found.ulid },
    counts,
  );
  return {
    consentUlid: found.ulid,
    clientUlid: client.ulid,
    withdrawn: result.withdrawn,
    takedownCount: result.takedownCount,
    message: outcomeMessage(CONSENT_MESSAGES.revoked, result.withdrawn, result.takedownCount),
  };
}

/**
 * Núcleo da exclusão, com o termo e os posts já travados (também a guarda usa). Publicado com as
 * mídias do termo e sem a retirada registrada → 409 (a lista de retirada sairia junto com o termo).
 * Tira do fluxo os posts em andamento, apaga a linha (vínculos e retiradas em cascata) e grava a
 * auditoria só com contagens e o ULID.
 */
export async function deleteLockedConsent(
  tx: Transaction,
  ctx: RequestContext,
  locked: { consent: ImageConsentRow; posts: Awaited<ReturnType<typeof lockUsage>>['posts'] },
  mediaCount: number,
  now: Date,
  options: { ignorePendingTakedowns?: boolean } = {},
): Promise<{ withdrawn: WithdrawResult; directory: string }> {
  const consent = locked.consent;
  // A guarda de restauração reaplica a exclusão pedida pelo titular mesmo com retirada pendente.
  if (
    !options.ignorePendingTakedowns &&
    (await pendingTakedownPostIds(tx, consent.id)).length > 0
  ) {
    throw new ConflictError(CONSENT_MESSAGES.deletePendingTakedown, {
      code: 'consent_pending_takedown',
    });
  }
  const withdrawn = await withdrawPostsForMedia(tx, ctx, locked.posts, 'deleted', now);
  await tx.delete(imageConsents).where(eq(imageConsents.id, consent.id));
  await recordActivity(
    {
      logName: 'ImageConsent',
      description: 'deleted',
      event: 'deleted',
      subject: { type: MorphType.ImageConsent, id: consent.id },
      causerId: ctx.user?.id ?? null,
      properties: {
        client_id: consent.clientId,
        consent_ulid: consent.ulid,
        media_count: mediaCount,
        drafted_count: withdrawn.drafted,
        had_file: consent.filePath !== null,
      },
    },
    tx,
  );
  return { withdrawn, directory: consentFileDirectory(consent.clientId, consent.ulid) };
}

/** Apaga a pasta do termo depois do commit (falha só vai para o log). */
export async function removeConsentDirectory(
  directory: string,
  consentUlid: string,
): Promise<void> {
  await getStorage()
    .removeTree(directory)
    .catch((error: unknown) => {
      log.warn(
        { consent_ulid: consentUlid, code: (error as NodeJS.ErrnoException).code },
        'Termo de imagem excluído, mas a pasta do arquivo não pôde ser apagada do disco',
      );
    });
}

/**
 * "Excluir" (C.4 e C.7, pedido do titular): digitar "excluir"; `consents.manage` no cliente. O
 * termo e o arquivo saem de vez; o arquivo sai depois do commit.
 */
export async function deleteImageConsent(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<ConsentWithdrawOutcome> {
  requireContextUser(ctx);
  const data = parseInput(consentDeleteSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'delete', found);
  const client = await anyClientOf(getDb(), found.clientId);
  const result = await withUsageRetries(
    (db) => readUsage(db, found.id),
    async (tx, usage) => {
      const locked = await lockConsentUsage(tx, found.id, usage);
      assertCan(ctx, imageConsentPolicy, 'delete', locked.consent);
      return deleteLockedConsent(tx, ctx, locked, usage.mediaIds.length, now);
    },
    CONSENT_MESSAGES.deleteRaced,
  );
  await removeConsentDirectory(result.directory, found.ulid);
  return {
    consentUlid: found.ulid,
    clientUlid: client.ulid,
    withdrawn: result.withdrawn,
    takedownCount: 0,
    message: outcomeMessage(CONSENT_MESSAGES.deleted, result.withdrawn, 0),
  };
}

// ---------------------------------------------------------------------------
// "Já retirei do ar"

/**
 * "Já retirei do ar" (CFM-D13): `consents.manage` no cliente. Vale para post publicado da lista de
 * retirada de um termo revogado ou vencido (senão 409). Grava quem e quando (o nome fica na linha:
 * a conta pode sair depois). A tabela de retiradas só recebe inclusão: nunca é travada; o termo fica
 * em `FOR SHARE` (a revogação e a exclusão esperam) e a chave única segura o clique duplo.
 */
export async function acknowledgeTakedown(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ consentUlid: string; postUlid: string; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(consentTakedownSchema, input);
  const found = await findConsentByUlid(data.consentUlid);
  assertCan(ctx, imageConsentPolicy, 'acknowledgeTakedown', found);
  if (!isUlid(data.postUlid)) {
    throw new ConflictError(CONSENT_MESSAGES.takedownNotPending, { code: 'takedown_not_pending' });
  }
  const client = await anyClientOf(getDb(), found.clientId);
  return withTransaction(async (tx) => {
    const [consent] = await tx
      .select()
      .from(imageConsents)
      .where(eq(imageConsents.id, found.id))
      .limit(1)
      .for('share');
    if (consent === undefined) {
      throw new NotFoundError(CONSENT_MESSAGES.notFound);
    }
    const status = statusOf(consent, clientToday(client, now));
    const [post] = await tx
      .select({ id: posts.id, ulid: posts.ulid })
      .from(posts)
      .where(
        and(
          eq(posts.ulid, data.postUlid),
          eq(posts.clientId, consent.clientId),
          isNull(posts.deletedAt),
        ),
      )
      .limit(1);
    const pending =
      status === 'revoked' || status === 'expired'
        ? await pendingTakedownPostIds(tx, consent.id)
        : [];
    if (post === undefined || !pending.includes(post.id)) {
      const already =
        post !== undefined &&
        (
          await tx
            .select({ id: imageConsentPostTakedowns.id })
            .from(imageConsentPostTakedowns)
            .where(
              and(
                eq(imageConsentPostTakedowns.imageConsentId, consent.id),
                eq(imageConsentPostTakedowns.postId, post.id),
              ),
            )
            .limit(1)
        ).length > 0;
      throw already
        ? new ConflictError(CONSENT_MESSAGES.takedownAlready, { code: 'takedown_already' })
        : new ConflictError(CONSENT_MESSAGES.takedownNotPending, { code: 'takedown_not_pending' });
    }
    const inserted = await tx
      .insert(imageConsentPostTakedowns)
      .values({
        clientId: consent.clientId,
        imageConsentId: consent.id,
        postId: post.id,
        acknowledgedBy: actor.id,
        acknowledgedByName: actor.name,
        acknowledgedAt: now,
        note: data.note,
      })
      .onConflictDoNothing({
        target: [imageConsentPostTakedowns.imageConsentId, imageConsentPostTakedowns.postId],
      })
      .returning({ id: imageConsentPostTakedowns.id });
    if (inserted.length === 0) {
      throw new ConflictError(CONSENT_MESSAGES.takedownAlready, { code: 'takedown_already' });
    }
    await recordActivity(
      {
        logName: 'ImageConsent',
        description: 'takedown_acknowledged',
        event: 'takedown_acknowledged',
        subject: { type: MorphType.ImageConsent, id: consent.id },
        causerId: actor.id,
        properties: { client_id: consent.clientId, post_ulid: post.ulid },
      },
      tx,
    );
    return {
      consentUlid: consent.ulid,
      postUlid: post.ulid,
      message: CONSENT_MESSAGES.takedownDone,
    };
  });
}

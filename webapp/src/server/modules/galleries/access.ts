import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { cookies } from 'next/headers';
import { z } from 'zod';
import {
  RATE_LIMITS,
  type RateLimitReservation,
  rateLimitIp,
  reserveRateLimit,
  throttle,
} from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan, can, isClient } from '@/server/authz/policy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { clients, galleries, galleryReviewers } from '@/server/db/schema';
import { decryptSecret, safeEqual } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import {
  describeWait,
  ForbiddenError,
  GoneError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { type RequestEvidence, requestEvidence } from '@/server/lib/evidence';
import { signPayload, verifySignedPayload } from '@/server/lib/signed-url';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { parsePublicToken, recordPublicOpen } from '@/server/modules/public-links';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { GalleryEventKind, GalleryMode, GalleryReviewerRole, GalleryStatus } from '@/shared/enums';
import { galleryDueDateTimeLabel, visitorCookieName } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import {
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  galleryHasReleased,
  galleryTimeState,
  type VisitorAccessState,
  visitorAccessState,
} from '@/shared/rules/galleries';
import { enterGallerySchema } from '@/shared/schemas/galleries';
import { recordGalleryEvent } from './activity';
import {
  assertClientActive,
  findGalleryByUlid,
  type GalleryReviewerRow,
  type GalleryRow,
} from './records';

/**
 * Acesso à galeria sem conta e pelo portal (ESPEC-FASES-2-4, F.5.2 e F.8):
 *
 * - **O link é a credencial.** `resolveGalleryLink` confere o formato do token (lixo na URL não
 *   consulta o banco), procura a pessoa pelo SHA-256 e lê, sem escopo de tenant, a galeria e o
 *   cliente dela; o estado sai de `visitorAccessState` (inexistente, rascunho, cliente arquivado →
 *   404; revogado → vencido → encerrado → travado → precisa de PIN).
 * - **Sessão do visitante:** cookie `rjg_<ulid da pessoa>` = `signPayload({ r, lv, pv })` (propósito
 *   próprio), 12 h com PIN e 30 dias sem, nunca além de "Disponível até"; `HttpOnly`, `Secure` em
 *   produção, `SameSite=Lax`, `Path=/galeria`. Só a Server Action `entrarNaGaleria` grava. Gerar
 *   link novo (`link_version`) ou trocar o PIN (`pin_version`) derruba quem estava dentro.
 * - **PIN:** 5 palpites a cada 15 min por pessoa e 20 por hora por IP (`reserveRateLimit`, o acerto
 *   devolve a vaga), conferido com `safeEqual` depois de `decryptSecret`, e a trava persistente de
 *   10 erros seguidos com incremento atômico (`RETURNING`): no máximo 10 palpites em 10⁶ antes de a
 *   agência intervir. O PIN nunca vai para log, evento ou resposta.
 * - **Portal:** `portalGalleryActor` confere `galleryPolicy.view` e põe a pessoa em
 *   `gallery_reviewers` com `user_id` (uma vez): decide quem tem `approvals.decide`, sugere quem
 *   só tem `comments.create`. O papel vale pelo que a policy diz agora, não pela linha.
 * - Abrir conta "abriu" no máximo uma vez a cada 30 min por pessoa (`recordPublicOpen`), nunca
 *   por robô de prévia; o GET da página não tem efeito colateral (quem conta é a Server Action
 *   ou `registerGalleryOpen`, depois da hidratação).
 */

export const GALLERY_SESSION_PURPOSE = 'gallery-session';
export const GALLERY_COOKIE_PATH = '/galeria';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

const sessionPayloadSchema = z.object({
  r: z.string().regex(ULID),
  lv: z.number().int().min(0),
  pv: z.number().int().min(0),
});

/** O cliente da galeria como o acesso precisa (ativo = nem arquivado nem excluído). */
export interface GalleryClientRef {
  id: number;
  ulid: string;
  name: string;
  timezone: string | null;
}

export interface ResolvedGalleryLink {
  reviewer: GalleryReviewerRow;
  gallery: GalleryRow;
  client: GalleryClientRef & { active: boolean };
}

export type GalleryLinkResolution =
  | { state: 'not_found' }
  | ({
      state: Exclude<VisitorAccessState, 'not_found'>;
      sessionValid: boolean;
    } & ResolvedGalleryLink);

/** Pessoa, galeria e cliente pelo token (sem escopo de tenant); `null` = inexistente ou lixo. */
export async function findGalleryLinkByToken(
  token: string,
  db: DbOrTx = getDb(),
): Promise<ResolvedGalleryLink | null> {
  const tokenHash = parsePublicToken(token);
  if (tokenHash === null) {
    return null;
  }
  const [row] = await db
    .select({
      reviewer: galleryReviewers,
      gallery: galleries,
      client: {
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        timezone: clients.timezone,
        deletedAt: clients.deletedAt,
      },
    })
    .from(galleryReviewers)
    .innerJoin(galleries, eq(galleries.id, galleryReviewers.galleryId))
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(and(eq(galleryReviewers.tokenHash, tokenHash), isNull(galleryReviewers.userId)))
    .limit(1);
  if (row === undefined || row.reviewer.clientId !== row.gallery.clientId) {
    return null;
  }
  const { deletedAt, ...client } = row.client;
  return {
    reviewer: row.reviewer,
    gallery: row.gallery,
    client: { ...client, active: deletedAt === null },
  };
}

/** Até quando vale a sessão do visitante: 12 h com PIN, 30 dias sem, nunca além da validade. */
export function gallerySessionExpiry(
  gallery: Pick<GalleryRow, 'pinEncrypted' | 'expiresAt'>,
  now: Date,
): Date {
  const seconds =
    gallery.pinEncrypted === null
      ? GALLERY_LIMITS.sessionWithoutPinSeconds
      : GALLERY_LIMITS.sessionWithPinSeconds;
  const limit = now.getTime() + seconds * 1000;
  const expires = gallery.expiresAt === null ? limit : Math.min(limit, gallery.expiresAt.getTime());
  return new Date(expires);
}

export interface GallerySessionCookie {
  name: string;
  value: string;
  options: {
    httpOnly: true;
    secure: boolean;
    sameSite: 'lax';
    path: typeof GALLERY_COOKIE_PATH;
    expires: Date;
  };
}

/** O cookie da sessão de uma pessoa (o valor é assinado; nada de segredo dentro dele). */
export function gallerySessionCookie(
  reviewer: Pick<GalleryReviewerRow, 'ulid' | 'linkVersion'>,
  gallery: Pick<GalleryRow, 'pinEncrypted' | 'pinVersion' | 'expiresAt'>,
  now: Date,
): GallerySessionCookie {
  const expires = gallerySessionExpiry(gallery, now);
  const value = signPayload(
    { r: reviewer.ulid, lv: reviewer.linkVersion, pv: gallery.pinVersion },
    { purpose: GALLERY_SESSION_PURPOSE, expiresAt: expires, now },
  );
  return {
    name: visitorCookieName(reviewer.ulid),
    value,
    options: {
      httpOnly: true,
      secure: getEnv().NODE_ENV === 'production',
      sameSite: 'lax',
      path: GALLERY_COOKIE_PATH,
      expires,
    },
  };
}

/**
 * O valor do cookie vale para esta pessoa agora? Assinatura e propósito, vencimento, a pessoa
 * certa e as versões atuais do link e do PIN.
 */
export function verifyGallerySession(
  value: string | null | undefined,
  reviewer: Pick<GalleryReviewerRow, 'ulid' | 'linkVersion'>,
  gallery: Pick<GalleryRow, 'pinVersion'>,
  now: Date,
): boolean {
  if (value === null || value === undefined || value === '') {
    return false;
  }
  const verified = verifySignedPayload(value, {
    purpose: GALLERY_SESSION_PURPOSE,
    schema: sessionPayloadSchema,
    now,
  });
  return (
    verified.ok &&
    verified.payload.r === reviewer.ulid &&
    verified.payload.lv === reviewer.linkVersion &&
    verified.payload.pv === gallery.pinVersion
  );
}

/** Lê o cookie da sessão de uma pessoa nesta requisição. */
export async function readGallerySessionCookie(reviewerUlid: string): Promise<string | null> {
  if (!ULID.test(reviewerUlid)) {
    return null;
  }
  return (await cookies()).get(visitorCookieName(reviewerUlid))?.value ?? null;
}

/** Grava o cookie da sessão (só numa Server Action ou Route Handler). */
export async function writeGallerySessionCookie(cookie: GallerySessionCookie): Promise<void> {
  (await cookies()).set({ name: cookie.name, value: cookie.value, ...cookie.options });
}

/**
 * Estado do link para a página e as ações (F.5.2). `sessionValue` = o cookie já lido (os testes e
 * as rotas passam); ausente, é lido de `cookies()` para a pessoa achada.
 */
export async function resolveGalleryLink(
  token: string,
  options: { now?: Date; sessionValue?: string | null } = {},
): Promise<GalleryLinkResolution> {
  const now = options.now ?? new Date();
  const found = await findGalleryLinkByToken(token);
  if (found === null) {
    return { state: 'not_found' };
  }
  const sessionValue =
    options.sessionValue !== undefined
      ? options.sessionValue
      : await readGallerySessionCookie(found.reviewer.ulid);
  const sessionValid = verifyGallerySession(sessionValue, found.reviewer, found.gallery, now);
  const state = visitorAccessState({
    now,
    found: true,
    galleryStatus: found.gallery.status,
    clientActive: found.client.active,
    linkRevokedAt: found.reviewer.linkRevokedAt,
    lockedAt: found.reviewer.lockedAt,
    expiresAt: found.gallery.expiresAt,
    selectionDueAt: found.gallery.selectionDueAt,
    mode: found.gallery.mode,
    hasReleased: galleryHasReleased(found.gallery),
    pinRequired: found.gallery.pinEncrypted !== null,
    sessionValid,
  });
  if (state === 'not_found') {
    return { state };
  }
  return { state, sessionValid, ...found };
}

// ---------------------------------------------------------------------------
// Textos dos estados indisponíveis

/** "15/03/2027": até quando a galeria ficou disponível (ou o dia em que foi encerrada). */
export function galleryAvailableUntilLabel(
  gallery: Pick<GalleryRow, 'expiresAt' | 'closedAt'>,
  timeZone: string,
): string {
  const date = gallery.expiresAt ?? gallery.closedAt ?? new Date();
  return formatIn(date, 'dd/MM/yyyy', timeZone);
}

/** O texto da tela (ou da recusa) para um estado indisponível do link. */
export function unavailableMessage(
  state: Exclude<VisitorAccessState, 'ok' | 'needs_pin'>,
  context: {
    gallery?: Pick<GalleryRow, 'expiresAt' | 'closedAt'> &
      Partial<Pick<GalleryRow, 'selectionDueAt'>>;
    timeZone?: string;
    agency: string;
  },
): string {
  switch (state) {
    case 'deadline_expired': {
      // G5-D7: prazo vencido sem escolha enviada = link expirado; nada foi apagado.
      const due = context.gallery?.selectionDueAt ?? null;
      return GALLERY_MESSAGES.deadlineExpired(
        due === null
          ? formatIn(new Date(), 'dd/MM', context.timeZone ?? 'UTC')
          : galleryDueDateTimeLabel(due, context.timeZone ?? 'UTC'),
        context.agency,
      );
    }
    case 'not_found':
      return GALLERY_MESSAGES.notFound(context.agency);
    case 'revoked':
      return GALLERY_MESSAGES.revoked(context.agency);
    case 'locked':
      return GALLERY_MESSAGES.linkLocked(context.agency);
    case 'expired':
    case 'closed':
      return GALLERY_MESSAGES.expired(
        context.gallery === undefined
          ? formatIn(new Date(), 'dd/MM/yyyy', context.timeZone ?? 'UTC')
          : galleryAvailableUntilLabel(context.gallery, context.timeZone ?? 'UTC'),
        context.agency,
      );
  }
}

/** Erro da ação para um estado indisponível: 404, 403 (travado) ou 410. */
function unavailableError(
  state: Exclude<VisitorAccessState, 'ok' | 'needs_pin'>,
  context: Parameters<typeof unavailableMessage>[1],
): Error {
  const message = unavailableMessage(state, context);
  if (state === 'not_found') {
    return new NotFoundError(message);
  }
  if (state === 'locked') {
    return new ForbiddenError(message);
  }
  return new GoneError(message);
}

async function agencyName(): Promise<string> {
  return (await getAgencyBranding()).name;
}

// ---------------------------------------------------------------------------
// Quem age: visitante do link ou usuário do portal

export type GalleryAccess =
  | { kind: 'link'; token: string; sessionValue?: string | null }
  | { kind: 'portal'; ctx: RequestContext; galleryUlid: string };

export interface GalleryActor {
  channel: 'link' | 'portal';
  /** Papel que vale agora (no portal, o da policy). */
  role: GalleryReviewerRole;
  reviewer: GalleryReviewerRow;
  gallery: GalleryRow;
  client: GalleryClientRef;
  /** Usuário do portal (nulo no link). */
  userId: number | null;
  /** Quem age, para o comprovante. */
  name: string;
  email: string | null;
  /** Chave dos limites por pessoa. */
  rateKey: string;
}

/**
 * Resolve quem age numa ação da galeria (coração, sugestão, pedido, envio, .zip): pelo link
 * (com a sessão do cookie válida) ou pelo portal (policy). Indisponível → 404/403/410 com o
 * texto da tela; sessão vencida ou ausente → 403 "Recarregue a página para entrar de novo".
 */
export async function resolveGalleryActor(
  access: GalleryAccess,
  now: Date = new Date(),
): Promise<GalleryActor> {
  if (access.kind === 'portal') {
    return portalGalleryActor(access.ctx, access.galleryUlid, now);
  }
  const resolution = await resolveGalleryLink(access.token, {
    now,
    ...(access.sessionValue !== undefined ? { sessionValue: access.sessionValue } : {}),
  });
  if (resolution.state === 'not_found') {
    throw unavailableError('not_found', { agency: await agencyName() });
  }
  const timeZone = displayTimezone(resolution.client.timezone);
  if (resolution.state !== 'ok' && resolution.state !== 'needs_pin') {
    throw unavailableError(resolution.state, {
      gallery: resolution.gallery,
      timeZone,
      agency: await agencyName(),
    });
  }
  if (!resolution.sessionValid) {
    throw new ForbiddenError(GALLERY_MESSAGES.sessionEnded);
  }
  const { reviewer, gallery, client } = resolution;
  return {
    channel: 'link',
    role: reviewer.role,
    reviewer,
    gallery,
    client: { id: client.id, ulid: client.ulid, name: client.name, timezone: client.timezone },
    userId: null,
    name: reviewer.name,
    email: reviewer.email,
    rateKey: `pessoa:${reviewer.ulid}`,
  };
}

/**
 * Portal (F.5.2): galeria por ULID sem escopo (inexistente 404; cliente arquivado 404), `view`
 * da policy (403; paciente só para quem decide), e a pessoa entra em `gallery_reviewers` com o
 * `user_id` uma vez (sem e-mail na linha: o do cadastro vale). Galeria fora do ar (encerrada ou
 * vencida) → 410.
 */
export async function portalGalleryActor(
  ctx: RequestContext,
  galleryUlid: string,
  now: Date = new Date(),
): Promise<GalleryActor> {
  const user = requireContextUser(ctx);
  const db = getDb();
  const gallery = await findGalleryByUlid(galleryUlid, db);
  const client = await assertClientActive(db, gallery.clientId);
  assertCan(ctx, galleryPolicy, 'view', gallery);
  if (!isClient(ctx)) {
    throw new ForbiddenError();
  }
  const decides = can(ctx, galleryPolicy, 'decide', gallery);
  if (!decides && !can(ctx, galleryPolicy, 'suggest', gallery)) {
    throw new ForbiddenError();
  }
  const expired = gallery.expiresAt !== null && gallery.expiresAt.getTime() <= now.getTime();
  if (!GalleryStatus.isLive(gallery.status) || expired) {
    throw unavailableError(gallery.status === GalleryStatus.Closed ? 'closed' : 'expired', {
      gallery,
      timeZone: displayTimezone(client.timezone),
      agency: await agencyName(),
    });
  }
  // G5-D7/D9: no portal vale a mesma regra do link (prazo vencido sem nada liberado → 410).
  if (
    gallery.mode === GalleryMode.Selection &&
    galleryTimeState({
      now,
      status: gallery.status,
      selectionDueAt: gallery.selectionDueAt,
      expiresAt: gallery.expiresAt,
      hasReleased: galleryHasReleased(gallery),
    }).linkExpired
  ) {
    throw unavailableError('deadline_expired', {
      gallery,
      timeZone: displayTimezone(client.timezone),
      agency: await agencyName(),
    });
  }
  const role = decides ? GalleryReviewerRole.Decider : GalleryReviewerRole.Reviewer;
  await db
    .insert(galleryReviewers)
    .values({
      clientId: gallery.clientId,
      galleryId: gallery.id,
      userId: user.id,
      name: user.name,
      email: null,
      role,
    })
    .onConflictDoNothing({
      target: [galleryReviewers.galleryId, galleryReviewers.userId],
      where: sql`user_id is not null`,
    });
  const [reviewer] = await db
    .select()
    .from(galleryReviewers)
    .where(and(eq(galleryReviewers.galleryId, gallery.id), eq(galleryReviewers.userId, user.id)))
    .limit(1);
  if (reviewer === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.galleryNotFound);
  }
  return {
    channel: 'portal',
    role,
    reviewer,
    gallery,
    client: { id: client.id, ulid: client.ulid, name: client.name, timezone: client.timezone },
    userId: user.id,
    name: user.name,
    email: user.email,
    rateKey: `usuario:${user.id}`,
  };
}

/** Primeiro nome de quem decide (para "Quem envia a escolha é Dra. Ana."). */
export async function deciderDisplayName(db: DbOrTx, galleryId: number): Promise<string | null> {
  const [decider] = await db
    .select({ name: galleryReviewers.name })
    .from(galleryReviewers)
    .where(
      and(
        eq(galleryReviewers.galleryId, galleryId),
        eq(galleryReviewers.role, GalleryReviewerRole.Decider),
        isNull(galleryReviewers.linkRevokedAt),
      ),
    )
    .orderBy(asc(galleryReviewers.id))
    .limit(1);
  return decider?.name ?? null;
}

// ---------------------------------------------------------------------------
// Entrar na galeria (o PIN) e "abriu"

export type EnterGalleryResult =
  | { kind: 'entered'; reviewerUlid: string; cookie: GallerySessionCookie; firstVisit: boolean }
  | {
      kind: 'unavailable';
      state: Exclude<VisitorAccessState, 'ok' | 'needs_pin'>;
      message: string;
    };

const OPEN_WINDOW_SECONDS = GALLERY_LIMITS.openWindowSeconds;

function openKey(reviewerUlid: string): string {
  return `galeria:${reviewerUlid}`;
}

function reservationWait(reservation: RateLimitReservation): string {
  return describeWait(Math.max(1, Math.ceil(reservation.retryAfterSeconds)));
}

/**
 * "Ver as fotos" / "Entrar" (`entrarNaGaleria`, F.5.2): 30 por 10 min por IP; o link precisa
 * estar no ar; com PIN, os limites por pessoa e por IP são reservados antes de conferir. PIN
 * errado grava a falha (e a trava no 10º erro seguido) e confirma a transação antes de recusar
 * (422 com as tentativas que restam); travado → o estado da tela. Acerto (ou galeria sem PIN):
 * zera as falhas, grava "abriu" e devolve o cookie da sessão para a Server Action gravar.
 */
export async function enterGallery(
  token: string,
  input: unknown,
  options: { now?: Date; meta?: RequestEvidence } = {},
): Promise<EnterGalleryResult> {
  const data = parseInput(enterGallerySchema, input);
  const now = options.now ?? new Date();
  const meta = options.meta ?? (await requestEvidence());
  try {
    await throttle(RATE_LIMITS.galleryEnter, rateLimitIp(meta.ip));
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(
        error.retryAfterSeconds,
        GALLERY_MESSAGES.rateLimited(describeWait(Math.max(1, error.retryAfterSeconds))),
      );
    }
    throw error;
  }
  const resolution = await resolveGalleryLink(token, { now, sessionValue: null });
  const agency = await agencyName();
  if (resolution.state === 'not_found') {
    return {
      kind: 'unavailable',
      state: 'not_found',
      message: unavailableMessage('not_found', { agency }),
    };
  }
  const timeZone = displayTimezone(resolution.client.timezone);
  if (resolution.state !== 'ok' && resolution.state !== 'needs_pin') {
    return {
      kind: 'unavailable',
      state: resolution.state,
      message: unavailableMessage(resolution.state, {
        gallery: resolution.gallery,
        timeZone,
        agency,
      }),
    };
  }
  const { reviewer, gallery } = resolution;

  if (gallery.pinEncrypted !== null) {
    if (data.pin === null) {
      throw ValidationError.field('pin', GALLERY_MESSAGES.pinFormat);
    }
    const person = await reserveRateLimit(RATE_LIMITS.galleryPin, `pessoa:${reviewer.ulid}`, {
      now: now.getTime(),
    });
    if (person.limited) {
      throw new RateLimitedError(
        person.retryAfterSeconds,
        GALLERY_MESSAGES.pinPaused(reservationWait(person)),
      );
    }
    const network = await reserveRateLimit(RATE_LIMITS.galleryPinIp, rateLimitIp(meta.ip), {
      now: now.getTime(),
    });
    if (network.limited) {
      await person.release();
      throw new RateLimitedError(network.retryAfterSeconds, GALLERY_MESSAGES.pinRateLimitedIp);
    }
    if (!safeEqual(decryptSecret(gallery.pinEncrypted), data.pin)) {
      const failure = await recordPinFailure(resolution, meta, now);
      if (failure.locked) {
        return {
          kind: 'unavailable',
          state: 'locked',
          message: GALLERY_MESSAGES.linkLocked(agency),
        };
      }
      const remaining = Math.max(
        1,
        Math.min(person.remaining, GALLERY_LIMITS.pinMaxFailures - failure.failures),
      );
      throw ValidationError.field('pin', GALLERY_MESSAGES.pinWrong(agency, remaining));
    }
    await person.release();
    await network.release();
  }

  const counted = await recordPublicOpen(openKey(reviewer.ulid), {
    windowSeconds: OPEN_WINDOW_SECONDS,
    userAgent: meta.userAgent,
  });
  const entered = await withTransaction(async (tx) => {
    const [updated] = await tx
      .update(galleryReviewers)
      .set({
        firstOpenedAt: sql`coalesce(${galleryReviewers.firstOpenedAt}, ${now})`,
        lastOpenedAt: now,
        ...(gallery.pinEncrypted !== null ? { pinFailures: 0 } : {}),
        updatedAt: now,
      })
      .where(
        and(
          eq(galleryReviewers.id, reviewer.id),
          isNull(galleryReviewers.lockedAt),
          isNull(galleryReviewers.linkRevokedAt),
          eq(galleryReviewers.linkVersion, reviewer.linkVersion),
        ),
      )
      .returning({ id: galleryReviewers.id });
    if (updated === undefined) {
      return false;
    }
    if (counted) {
      await recordGalleryEvent(tx, {
        gallery,
        kind: GalleryEventKind.Opened,
        reviewerId: reviewer.id,
        meta,
      });
    }
    return true;
  });
  if (!entered) {
    // Revogado, travado ou reemitido entre a conferência e a gravação: o estado de agora.
    const again = await resolveGalleryLink(token, { now, sessionValue: null });
    const state = again.state === 'ok' || again.state === 'needs_pin' ? 'revoked' : again.state;
    return {
      kind: 'unavailable',
      state,
      message: unavailableMessage(state, {
        ...(again.state === 'not_found' ? {} : { gallery: again.gallery }),
        timeZone,
        agency,
      }),
    };
  }
  return {
    kind: 'entered',
    reviewerUlid: reviewer.ulid,
    cookie: gallerySessionCookie(reviewer, gallery, now),
    firstVisit: reviewer.firstOpenedAt === null,
  };
}

/**
 * PIN errado: soma a falha numa instrução só (`RETURNING`) e, no 10º erro seguido, trava o link;
 * grava `pin_failed` (e `link_locked`) com IP e navegador. Confirma antes de quem chama recusar.
 */
async function recordPinFailure(
  link: ResolvedGalleryLink,
  meta: RequestEvidence,
  now: Date,
): Promise<{ failures: number; locked: boolean }> {
  return withTransaction(async (tx) => {
    const [row] = await tx
      .update(galleryReviewers)
      .set({
        pinFailures: sql`${galleryReviewers.pinFailures} + 1`,
        lockedAt: sql`case when ${galleryReviewers.pinFailures} + 1 >= ${GALLERY_LIMITS.pinMaxFailures} then ${now}::timestamptz else ${galleryReviewers.lockedAt} end`,
        updatedAt: now,
      })
      .where(and(eq(galleryReviewers.id, link.reviewer.id), isNull(galleryReviewers.lockedAt)))
      .returning({ failures: galleryReviewers.pinFailures, lockedAt: galleryReviewers.lockedAt });
    if (row === undefined) {
      return { failures: GALLERY_LIMITS.pinMaxFailures, locked: true };
    }
    await recordGalleryEvent(tx, {
      gallery: link.gallery,
      kind: GalleryEventKind.PinFailed,
      reviewerId: link.reviewer.id,
      meta,
      details: { failures: row.failures },
    });
    const locked = row.lockedAt !== null;
    if (locked) {
      await recordGalleryEvent(tx, {
        gallery: link.gallery,
        kind: GalleryEventKind.LinkLocked,
        reviewerId: link.reviewer.id,
        meta,
      });
    }
    return { failures: row.failures, locked };
  });
}

/**
 * "Abriu" nas visitas seguintes (com o cookie válido), pedido pela tela depois da hidratação: o
 * GET da página não conta (robô de prévia e pré-carregamento não viram abertura). No máximo um
 * evento a cada 30 min por pessoa.
 */
export async function registerGalleryOpen(
  token: string,
  options: { now?: Date; meta?: RequestEvidence; sessionValue?: string | null } = {},
): Promise<{ counted: boolean }> {
  const now = options.now ?? new Date();
  const actor = await resolveGalleryActor(
    {
      kind: 'link',
      token,
      ...(options.sessionValue !== undefined ? { sessionValue: options.sessionValue } : {}),
    },
    now,
  );
  const meta = options.meta ?? (await requestEvidence());
  const counted = await recordPublicOpen(openKey(actor.reviewer.ulid), {
    windowSeconds: OPEN_WINDOW_SECONDS,
    userAgent: meta.userAgent,
  });
  if (!counted) {
    return { counted: false };
  }
  await withTransaction(async (tx) => {
    await tx
      .update(galleryReviewers)
      .set({
        firstOpenedAt: sql`coalesce(${galleryReviewers.firstOpenedAt}, ${now})`,
        lastOpenedAt: now,
        updatedAt: now,
      })
      .where(eq(galleryReviewers.id, actor.reviewer.id));
    await recordGalleryEvent(tx, {
      gallery: actor.gallery,
      kind: GalleryEventKind.Opened,
      reviewerId: actor.reviewer.id,
      meta,
    });
  });
  return { counted: true };
}

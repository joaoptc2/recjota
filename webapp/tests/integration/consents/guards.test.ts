import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb, getPool } from '@/server/db/client';
import { ensureRuntimeRole } from '@/server/db/runtime-role';
import {
  activityLog,
  imageConsentMedia,
  imageConsentPostTakedowns,
  imageConsents,
  mediaAssets,
  notifications,
  posts,
} from '@/server/db/schema';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { ConflictError, DomainError, ForbiddenError } from '@/server/lib/errors';
import { sentMail } from '@/server/mail/transport';
import {
  acknowledgeTakedown,
  deleteImageConsent,
  revokeImageConsent,
} from '@/server/modules/consents/actions/consents';
import { linkConsentMedia, unlinkConsentMedia } from '@/server/modules/consents/actions/links';
import { exportClientConsents } from '@/server/modules/consents/lgpd';
import { getImageConsent, listClientConsents } from '@/server/modules/consents/queries';
import {
  collectConsentRevocations,
  reapplyConsentRevocations,
} from '@/server/modules/consents/restore';
import { runConsentCheck } from '@/server/modules/consents/routine';
import { setMediaPatientPresence } from '@/server/modules/media/actions/patient-presence';
import { markPostPublished } from '@/server/modules/posts/actions/mark-published';
import { PatientPresence, PostStatus, RoleName } from '@/shared/enums';
import { CONSENT_MESSAGES } from '@/shared/rules/consents';
import { contextFor } from '../../helpers/auth';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import {
  createClientComplianceProfile,
  createImageConsent,
  linkImageConsentMedia,
} from '../../helpers/fase5';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Autorizações de imagem (ESPEC-FASE-5, C.5 a C.8 e revisão adversarial; trilha C1): marcação de
 * paciente por papel, "Marcar como publicado" com termo revogado/vencido/ausente, a rotina
 * `conferir-autorizacoes`, corridas com a revogação, o papel de runtime, exportação LGPD e a guarda
 * de restauração. Nome de paciente nunca em log, auditoria, notificação ou e-mail.
 */

const SECRET_NAME = 'Joana Sigilosa Paciente';
const NOW = new Date('2027-03-10T15:00:00.000Z');
const TODAY = '2027-03-10';

async function world(options: { medical?: boolean } = {}) {
  const client = await createClient({ name: 'Clínica Horizonte', timezone: 'America/Sao_Paulo' });
  if (options.medical) {
    await createClientComplianceProfile({ clientId: client.id });
  }
  const owner = await createUser({ role: RoleName.Owner });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const criador = await createUser({ role: RoleName.Criador, clients: [client] });
  const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
  return {
    client,
    owner,
    gestor,
    ctx: {
      owner: await contextFor(owner),
      gestor: await contextFor(gestor),
      criador: await contextFor(criador),
      portal: await contextFor(portal),
    },
  };
}

async function postWith(
  clientId: number,
  media: { id: number },
  state: 'awaitingClient' | 'approved' | 'scheduled' | 'published' = 'approved',
) {
  const post = await createPost({ clientId, state, scheduledAt: NOW });
  await attachMediaToPost(post, media);
  return post;
}

async function statusOf(post: { id: number }) {
  const [row] = await getDb()
    .select({ status: posts.status, version: posts.currentVersion })
    .from(posts)
    .where(eq(posts.id, post.id));
  return row;
}

async function presenceOf(media: { id: number }) {
  const [row] = await getDb()
    .select({ presence: mediaAssets.patientPresence })
    .from(mediaAssets)
    .where(eq(mediaAssets.id, media.id));
  return row?.presence;
}

async function rejects(promise: Promise<unknown>, kind: new (...args: never[]) => Error) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as Error;
}

function presenceInput(media: { ulid: string }, presence: string, expected: string) {
  return { mediaUlid: media.ulid, presence, expectedPresence: expected, origin: 'biblioteca' };
}

describe('tenancy: gestor de outro cliente', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('recebe 403 em listar, ver, ligar, desligar, revogar, excluir, registrar retirada e marcar paciente', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({ clientId: w.client.id, revokedAt: NOW });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const published = await postWith(w.client.id, media, 'published');
    const outsider = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [await createClient()] }),
    );
    const ref = { consentUlid: consent.ulid };
    for (const attempt of [
      () => listClientConsents(outsider, { clientUlid: w.client.ulid }, NOW),
      () =>
        getImageConsent(outsider, { clientUlid: w.client.ulid, consentUlid: consent.ulid }, NOW),
      () => linkConsentMedia(outsider, { ...ref, mediaUlids: [media.ulid] }, NOW),
      () => unlinkConsentMedia(outsider, { ...ref, mediaUlid: media.ulid }, NOW),
      () => revokeImageConsent(outsider, { ...ref, note: null }, NOW),
      () => deleteImageConsent(outsider, { ...ref, confirmation: 'excluir' }, NOW),
      () => acknowledgeTakedown(outsider, { ...ref, postUlid: published.ulid, note: null }, NOW),
      () => setMediaPatientPresence(outsider, presenceInput(media, 'none', 'recognizable'), NOW),
    ]) {
      await rejects(attempt(), ForbiddenError);
    }
    expect(await getDb().select().from(imageConsentPostTakedowns)).toEqual([]);
    expect(await presenceOf(media)).toBe(PatientPresence.Recognizable);
  });
});

describe('marcação de paciente na mídia (revisão adversarial)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('criador marca paciente; não baixa a marcação (nem de "Sem classificação" para "Sem paciente"); gestor baixa; portal não marca', async () => {
    const w = await world();
    const media = await createMediaAsset({ clientId: w.client.id });
    expect(await presenceOf(media)).toBe(PatientPresence.Unknown);

    await rejects(
      setMediaPatientPresence(w.ctx.criador, presenceInput(media, 'none', 'unknown'), NOW),
      ForbiddenError,
    );
    const raised = await setMediaPatientPresence(
      w.ctx.criador,
      presenceInput(media, 'recognizable', 'unknown'),
      NOW,
    );
    expect(raised.changed).toBe(true);
    expect(await presenceOf(media)).toBe(PatientPresence.Recognizable);

    const lowered = await rejects(
      setMediaPatientPresence(
        w.ctx.criador,
        presenceInput(media, 'anonymized', 'recognizable'),
        NOW,
      ),
      ForbiddenError,
    );
    expect(lowered.message).toBe(CONSENT_MESSAGES.presenceLowerForbidden);
    await rejects(
      setMediaPatientPresence(w.ctx.portal, presenceInput(media, 'none', 'recognizable'), NOW),
      ForbiddenError,
    );

    // Tela velha: 409, nada muda.
    await rejects(
      setMediaPatientPresence(w.ctx.gestor, presenceInput(media, 'none', 'unknown'), NOW),
      ConflictError,
    );
    await setMediaPatientPresence(w.ctx.gestor, presenceInput(media, 'none', 'recognizable'), NOW);
    expect(await presenceOf(media)).toBe(PatientPresence.None);

    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'patient_presence_changed'));
    expect(audit).toHaveLength(2);
    expect(audit[0]?.properties).toMatchObject({
      client_id: w.client.id,
      media_ulid: media.ulid,
      from: 'unknown',
      to: 'recognizable',
    });
  });

  it('marcar paciente sem termo válido tira do fluxo os posts que dependem da mídia; publicado fica', async () => {
    const w = await world();
    const media = await createMediaAsset({ clientId: w.client.id });
    const approved = await postWith(w.client.id, media, 'approved');
    const published = await postWith(w.client.id, media, 'published');

    const outcome = await setMediaPatientPresence(
      w.ctx.criador,
      presenceInput(media, 'anonymized', 'unknown'),
      NOW,
    );
    expect(outcome.withdrawn.drafted).toBe(1);
    expect((await statusOf(approved))?.status).toBe(PostStatus.Draft);
    expect((await statusOf(published))?.status).toBe(PostStatus.Published);
  });

  it('com termo válido, paciente reconhecível só tira do fluxo em cliente da área médica', async () => {
    const plain = await world();
    const plainMedia = await createMediaAsset({
      clientId: plain.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    const plainConsent = await createImageConsent({ clientId: plain.client.id });
    await linkImageConsentMedia({ consent: plainConsent, mediaAsset: plainMedia });
    const plainPost = await postWith(plain.client.id, plainMedia);
    await setMediaPatientPresence(
      plain.ctx.gestor,
      presenceInput(plainMedia, 'recognizable', 'anonymized'),
      NOW,
    );
    expect((await statusOf(plainPost))?.status).toBe(PostStatus.Approved);

    const medical = await world({ medical: true });
    const media = await createMediaAsset({
      clientId: medical.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    const consent = await createImageConsent({ clientId: medical.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const post = await postWith(medical.client.id, media);
    await setMediaPatientPresence(
      medical.ctx.gestor,
      presenceInput(media, 'recognizable', 'anonymized'),
      NOW,
    );
    expect((await statusOf(post))?.status).toBe(PostStatus.Draft);
  });
});

describe('"Marcar como publicado" confere as autorizações', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  async function mark(ctx: Awaited<ReturnType<typeof contextFor>>, postId: number) {
    const [row] = await getDb().select().from(posts).where(eq(posts.id, postId));
    if (row === undefined) throw new Error('post sumiu');
    return markPostPublished(
      ctx,
      { postUlid: row.ulid, expectedLockVersion: String(row.lockVersion) },
      NOW,
    );
  }

  it('termo revogado ou vencido, ou paciente sem termo: 409 citando o arquivo; "Sem classificação" e "Sem paciente" passam', async () => {
    const w = await world();
    const revokedMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
      filename: 'antes-depois.jpg',
    });
    const revoked = await createImageConsent({ clientId: w.client.id, revokedAt: NOW });
    await linkImageConsentMedia({ consent: revoked, mediaAsset: revokedMedia });
    const p1 = await postWith(w.client.id, revokedMedia);
    const e1 = (await rejects(mark(w.ctx.gestor, p1.id), DomainError)) as DomainError;
    expect(e1.message).toBe(CONSENT_MESSAGES.markPublishedBlocked('antes-depois.jpg'));
    expect(e1.message).toBe(
      'A autorização de imagem de antes-depois.jpg venceu ou foi revogada. Atualize a autorização ou troque a mídia antes de marcar como publicado.',
    );
    expect(e1.status).toBe(409);

    const expiredMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
      filename: 'sorriso.jpg',
    });
    const expired = await createImageConsent({
      clientId: w.client.id,
      signedOn: '2026-12-01',
      validUntil: '2027-03-09',
    });
    await linkImageConsentMedia({ consent: expired, mediaAsset: expiredMedia });
    const p2 = await postWith(w.client.id, expiredMedia);
    const e2 = await rejects(mark(w.ctx.gestor, p2.id), DomainError);
    expect(e2.message).toBe(CONSENT_MESSAGES.markPublishedBlocked('sorriso.jpg'));

    const bareMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
      filename: 'sem-termo.jpg',
    });
    const p3 = await postWith(w.client.id, bareMedia);
    const e3 = await rejects(mark(w.ctx.gestor, p3.id), DomainError);
    expect(e3.message).toBe(CONSENT_MESSAGES.markPublishedMissing('sem-termo.jpg'));

    const unknown = await createMediaAsset({ clientId: w.client.id });
    const none = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.None,
    });
    const p4 = await createPost({ clientId: w.client.id, state: 'approved', scheduledAt: NOW });
    await attachMediaToPost(p4, unknown, { position: 0 });
    await attachMediaToPost(p4, none, { position: 1 });
    await mark(w.ctx.gestor, p4.id);
    expect((await statusOf(p4))?.status).toBe(PostStatus.Published);

    // Com termo válido no dia, publica.
    const okMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const ok = await createImageConsent({ clientId: w.client.id, validUntil: TODAY });
    await linkImageConsentMedia({ consent: ok, mediaAsset: okMedia });
    const p5 = await postWith(w.client.id, okMedia);
    await mark(w.ctx.gestor, p5.id);
    expect((await statusOf(p5))?.status).toBe(PostStatus.Published);
  });
});

describe('rotina conferir-autorizacoes', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('avisa uma vez do termo vencendo com post dependente; sem post dependente, não marca', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({
      clientId: w.client.id,
      subjectName: SECRET_NAME,
      signedOn: '2026-12-01',
      validUntil: '2027-03-20',
    });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    await postWith(w.client.id, media, 'scheduled');
    const idle = await createImageConsent({
      clientId: w.client.id,
      signedOn: '2026-12-01',
      validUntil: '2027-03-18',
    });
    const log = captureLogger();

    const first = await runConsentCheck(NOW, { logger: log.logger });
    expect(first).toMatchObject({ warned: 1, expired: 0, failed: 0, suspended: null });
    const second = await runConsentCheck(NOW, { logger: log.logger });
    expect(second.warned).toBe(0);

    const [warnedRow] = await getDb()
      .select({ warned: imageConsents.expiryWarnedAt })
      .from(imageConsents)
      .where(eq(imageConsents.id, consent.id));
    expect(warnedRow?.warned).not.toBeNull();
    const [idleRow] = await getDb()
      .select({ warned: imageConsents.expiryWarnedAt })
      .from(imageConsents)
      .where(eq(imageConsents.id, idle.id));
    expect(idleRow?.warned).toBeNull();

    const notes = await getDb().select().from(notifications);
    expect(notes.length).toBeGreaterThan(0);
    expect(sentMail().length).toBeGreaterThan(0);
    for (const text of [JSON.stringify(notes), JSON.stringify(sentMail()), log.text()]) {
      expect(text).not.toContain('Joana');
    }
  });

  it('termo vencido: tira do fluxo uma vez, registra e não refaz; cliente arquivado fica de fora', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    const consent = await createImageConsent({
      clientId: w.client.id,
      subjectName: SECRET_NAME,
      signedOn: '2026-12-01',
      validUntil: '2027-03-09',
    });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const scheduled = await postWith(w.client.id, media, 'scheduled');
    const published = await postWith(w.client.id, media, 'published');

    const archived = await createClient({ deletedAt: NOW, timezone: 'America/Sao_Paulo' });
    const archivedConsent = await createImageConsent({
      clientId: archived.id,
      signedOn: '2026-12-01',
      validUntil: '2027-03-01',
    });

    const log = captureLogger();
    const first = await runConsentCheck(NOW, { logger: log.logger });
    expect(first).toMatchObject({ expired: 1, drafted: 1, takedown: 1, failed: 0 });
    expect((await statusOf(scheduled))?.status).toBe(PostStatus.Draft);
    expect((await statusOf(published))?.status).toBe(PostStatus.Published);
    const again = await runConsentCheck(NOW, { logger: log.logger });
    expect(again.expired).toBe(0);

    const [row] = await getDb()
      .select({ processed: imageConsents.expiredProcessedAt })
      .from(imageConsents)
      .where(eq(imageConsents.id, consent.id));
    expect(row?.processed).not.toBeNull();
    const [archivedRow] = await getDb()
      .select({ processed: imageConsents.expiredProcessedAt })
      .from(imageConsents)
      .where(eq(imageConsents.id, archivedConsent.id));
    expect(archivedRow?.processed).toBeNull();
    expect(log.text()).not.toContain('Joana');
    expect(JSON.stringify(await getDb().select().from(activityLog))).not.toContain('Joana');
  });
});

describe('corridas com a revogação (A.8)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('post novo ligado à mídia durante a revogação: a revogação espera, refaz e tira o post novo do fluxo', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const old = await postWith(w.client.id, media, 'approved');
    const fresh = await createPost({ clientId: w.client.id, state: 'approved', scheduledAt: NOW });

    // Outra transação liga a mídia ao post novo e ainda não confirmou (FOR KEY SHARE na mídia).
    const held = await holdLock([
      [
        'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
        [fresh.id, media.id],
      ],
    ]);
    const revoking = settle(
      revokeImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, note: null }, NOW),
    );
    await waitForLockWaiters(1);
    await held.release();
    const result = await revoking;
    expect(result.ok, result.ok ? '' : String(result.error)).toBe(true);
    expect((await statusOf(old))?.status).toBe(PostStatus.Draft);
    expect((await statusOf(fresh))?.status).toBe(PostStatus.Draft);
  });

  it('envio que trava o post primeiro: a revogação espera o post e o tira do fluxo depois, sem deadlock', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const post = await postWith(w.client.id, media, 'approved');

    const held = await holdLock([
      ['select id from posts where id = $1 for update', [post.id]],
      ['select id from media_assets where id = $1 for share', [media.id]],
      ["update posts set status = 'scheduled' where id = $1", [post.id]],
    ]);
    const revoking = settle(
      revokeImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, note: null }, NOW),
    );
    await waitForLockWaiters(1);
    await held.release();
    const result = await revoking;
    if (!result.ok) {
      expect(sqlState(result.error)).not.toBe('40P01');
    }
    expect(result.ok).toBe(true);
    expect((await statusOf(post))?.status).toBe(PostStatus.Draft);
  });

  it('desligar a mídia de post publicado é recusado; a retirada fica registrada', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    await postWith(w.client.id, media, 'published');
    const error = await rejects(
      unlinkConsentMedia(w.ctx.gestor, { consentUlid: consent.ulid, mediaUlid: media.ulid }, NOW),
      ConflictError,
    );
    expect(error.message).toBe(CONSENT_MESSAGES.unlinkPublished);
  });
});

describe('papel de runtime (sem UPDATE/DELETE nas retiradas)', () => {
  useInlineMail();
  const tag = `${process.pid}_${randomBytes(3).toString('hex')}`;
  const createdRoles: string[] = [];

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  afterAll(async () => {
    for (const role of createdRoles) {
      await getPool()
        .query(`drop role if exists ${quoteIdent(role)}`)
        .catch(() => undefined);
    }
  });

  it('revoga, registra a retirada, exclui e roda a rotina com o papel restrito', async () => {
    const w = await world();
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Recognizable,
    });
    const consent = await createImageConsent({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const published = await postWith(w.client.id, media, 'published');
    const expiring = await createImageConsent({
      clientId: w.client.id,
      signedOn: '2026-12-01',
      validUntil: '2027-03-01',
    });
    await linkImageConsentMedia({ consent: expiring });

    const user = `rjt_c1_${tag}`;
    createdRoles.push(user);
    const url = new URL(getEnv().DATABASE_URL);
    url.username = encodeURIComponent(user);
    url.password = encodeURIComponent(randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, url.toString());
    vi.stubEnv('DATABASE_URL', url.toString());
    resetEnvCache();
    try {
      await revokeImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, note: null }, NOW);
      const [post] = await getDb().select().from(posts).where(eq(posts.id, published.id));
      await acknowledgeTakedown(
        w.ctx.gestor,
        { consentUlid: consent.ulid, postUlid: post?.ulid ?? '', note: null },
        NOW,
      );
      // Duas vezes: o ON CONFLICT DO NOTHING não precisa de UPDATE.
      await rejects(
        acknowledgeTakedown(
          w.ctx.gestor,
          { consentUlid: consent.ulid, postUlid: post?.ulid ?? '', note: null },
          NOW,
        ),
        ConflictError,
      );
      await deleteImageConsent(
        w.ctx.gestor,
        { consentUlid: consent.ulid, confirmation: 'excluir' },
        NOW,
      );
      const routine = await runConsentCheck(NOW, { logger: captureLogger().logger });
      expect(routine).toMatchObject({ expired: 1, failed: 0 });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
    expect(
      await getDb().select().from(imageConsents).where(eq(imageConsents.id, consent.id)),
    ).toEqual([]);
    expect(
      await getDb()
        .select()
        .from(imageConsentPostTakedowns)
        .where(eq(imageConsentPostTakedowns.imageConsentId, consent.id)),
    ).toEqual([]);
  });
});

describe('exportação LGPD e guarda de restauração', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('exportação traz nomes em claro, sem caminho nem coluna cifrada, e o arquivo na pasta autorizacoes/', async () => {
    const w = await world();
    const consent = await createImageConsent({
      clientId: w.client.id,
      subjectName: SECRET_NAME,
      guardianName: 'Responsável Fictício',
    });
    const link = await linkImageConsentMedia({ consent });
    const data = await exportClientConsents(getDb(), w.client.id, NOW);
    expect(data.consents).toHaveLength(1);
    const row = data.consents[0] ?? {};
    expect(row).toMatchObject({
      subject_name: SECRET_NAME,
      guardian_name: 'Responsável Fictício',
      tem_arquivo: true,
    });
    expect(Object.keys(row).some((key) => key.endsWith('_encrypted'))).toBe(false);
    expect(row).not.toHaveProperty('file_path');
    expect(data.media).toHaveLength(1);
    expect(data.media[0]).toMatchObject({ autorizacao_ulid: consent.ulid });
    expect(data.files).toEqual([
      { relativePath: consent.filePath, archivePath: `autorizacoes/${consent.ulid}.pdf` },
    ]);
    expect(link.imageConsentId).toBe(consent.id);
  });

  it('coleta a revogação, o desligamento e a marcação depois do ponto e reaplica no banco que voltou', async () => {
    const w = await world();
    const point = new Date(Date.now() - 1000);
    const media = await createMediaAsset({ clientId: w.client.id });
    const consent = await createImageConsent({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const other = await createImageConsent({ clientId: w.client.id });
    const otherMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    await linkImageConsentMedia({ consent: other, mediaAsset: otherMedia });
    const post = await postWith(w.client.id, media, 'approved');

    await setMediaPatientPresence(w.ctx.criador, presenceInput(media, 'recognizable', 'unknown'));
    await revokeImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, note: null });
    await unlinkConsentMedia(w.ctx.gestor, { consentUlid: other.ulid, mediaUlid: otherMedia.ulid });

    const collected = await collectConsentRevocations(systemContext(), point);
    expect(collected.imageConsents).toEqual(
      expect.arrayContaining([
        `revoked:${consent.ulid}`,
        `unlinked:${other.ulid}:${otherMedia.ulid}`,
      ]),
    );
    expect(collected.mediaPatientFlags).toEqual([`${media.ulid}:recognizable`]);

    // O banco "voltou": termo valendo de novo, vínculo de volta, mídia sem classificação, post aprovado.
    await getDb()
      .update(imageConsents)
      .set({ revokedAt: null, revokedBy: null, revocationNote: null })
      .where(eq(imageConsents.id, consent.id));
    await getDb()
      .insert(imageConsentMedia)
      .values({ clientId: w.client.id, imageConsentId: other.id, mediaAssetId: otherMedia.id });
    await getDb()
      .update(mediaAssets)
      .set({ patientPresence: PatientPresence.Unknown })
      .where(eq(mediaAssets.id, media.id));
    await getDb().update(posts).set({ status: PostStatus.Approved }).where(eq(posts.id, post.id));

    const result = await reapplyConsentRevocations(collected);
    expect(result).toMatchObject({ revoked: 1, unlinked: 1, flags: 1, missing: 0 });
    expect(await presenceOf(media)).toBe(PatientPresence.Recognizable);
    expect((await statusOf(post))?.status).toBe(PostStatus.Draft);
    expect(
      await getDb()
        .select()
        .from(imageConsentMedia)
        .where(
          and(
            eq(imageConsentMedia.imageConsentId, other.id),
            eq(imageConsentMedia.mediaAssetId, otherMedia.id),
          ),
        ),
    ).toEqual([]);
    // Idempotente.
    const again = await reapplyConsentRevocations(collected);
    expect(again).toMatchObject({ revoked: 0, unlinked: 0, flags: 0 });
  });
});

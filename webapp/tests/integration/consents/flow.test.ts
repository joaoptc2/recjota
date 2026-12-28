import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/anexos/enviar/route';
import { GET as fileGet } from '@/app/api/autorizacoes/[ulid]/arquivo/route';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  approvalLinks,
  imageConsentMedia,
  imageConsentPostTakedowns,
  imageConsents,
  mediaAssets,
  notifications,
  posts,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { sentMail } from '@/server/mail/transport';
import {
  acknowledgeTakedown,
  createImageConsent as createConsentUseCase,
  deleteImageConsent,
  revokeImageConsent,
  updateImageConsent,
} from '@/server/modules/consents/actions/consents';
import { linkConsentMedia, unlinkConsentMedia } from '@/server/modules/consents/actions/links';
import { countClientConsents, getImageConsent } from '@/server/modules/consents/queries';
import { ApprovalStatus, PatientPresence, PostStatus, RoleName } from '@/shared/enums';
import { localDateIn } from '@/shared/rules/agency-time';
import { CONSENT_MESSAGES } from '@/shared/rules/consents';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createApprovalLink,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import { createImageConsent, linkImageConsentMedia } from '../../helpers/fase5';
import { sqlState } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Autorizações de imagem (ESPEC-FASE-5, C.4, C.5 e C.8; trilha C1): termo com arquivo, ligação com
 * mídia, revogação (posts saem do fluxo), retirada à mão, exclusão e o arquivo pela rota. Nome de
 * paciente nunca em auditoria, notificação nem e-mail.
 */

const storage = setupTemporaryStorage('rj-autorizacoes-');
const SECRET_NAME = 'Maria Paciente Sigilosa';
// "Hoje" no fuso do cliente das fábricas (America/Sao_Paulo), como o caso de uso confere: a data
// em UTC passa à frente entre 00:00 e 03:00 UTC e a assinatura cairia "depois de hoje".
const TODAY = localDateIn(new Date(), 'America/Sao_Paulo');

function pdfBytes(extra = 0): Uint8Array<ArrayBuffer> {
  const text = `%PDF-1.4\n1 0 obj<<>>endobj\n${'%'.repeat(extra)}\ntrailer<<>>\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(text, 'latin1'));
}

async function upload(consentUlid: string, body: BodyInit, headers: Record<string, string> = {}) {
  const response = await uploadRoute(
    new Request(`http://localhost:3000/api/anexos/enviar?alvo=image_consent&id=${consentUlid}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        origin: 'http://localhost:3000',
        'content-type': 'application/octet-stream',
        ...headers,
      },
      body,
      duplex: 'half',
    } as RequestInit),
  );
  return { response, json: (await response.json()) as { ok: boolean; message: string } };
}

function download(ulid: string) {
  return fileGet(new Request(`http://localhost:3000/api/autorizacoes/${ulid}/arquivo`), {
    params: Promise.resolve({ ulid }),
  });
}

async function world() {
  const client = await createClient({ name: 'Clínica Sorriso' });
  const owner = await createUser({ role: RoleName.Owner });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const criador = await createUser({ role: RoleName.Criador, clients: [client] });
  const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
  return {
    client,
    owner,
    gestor,
    criador,
    portal,
    ctx: {
      owner: await contextFor(owner),
      gestor: await contextFor(gestor),
      criador: await contextFor(criador),
      portal: await contextFor(portal),
    },
  };
}

function formInput(clientUlid: string, overrides: Record<string, unknown> = {}) {
  return {
    clientUlid,
    subjectKind: 'patient',
    subjectName: SECRET_NAME,
    subjectIsMinor: null,
    guardianName: null,
    purpose: 'Divulgação do tratamento no Instagram da clínica',
    channels: ['instagram'],
    signedOn: TODAY,
    validUntil: null,
    ...overrides,
  };
}

async function reload<T extends { id: number }>(post: T) {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) throw new Error('post sumiu');
  return row;
}

async function rejects(promise: Promise<unknown>, kind: new (...args: never[]) => Error) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(kind);
  return error as Error;
}

describe('autorizações de imagem: cadastro, arquivo e download', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('cadastra cifrando o nome, nasce Incompleta e a auditoria não leva nome nem finalidade', async () => {
    const w = await world();
    const saved = await createConsentUseCase(w.ctx.gestor, formInput(w.client.ulid));
    expect(saved.message).toBe(CONSENT_MESSAGES.created);
    const [row] = await getDb()
      .select()
      .from(imageConsents)
      .where(eq(imageConsents.id, saved.consent.id));
    expect(row?.subjectNameEncrypted).not.toContain('Maria');
    const detail = await getImageConsent(w.ctx.gestor, {
      clientUlid: w.client.ulid,
      consentUlid: saved.consent.ulid,
    });
    expect(detail.consent.status).toBe('incomplete');
    expect(detail.consent.subjectName).toBe(SECRET_NAME);
    const audits = await getDb().select().from(activityLog);
    expect(JSON.stringify(audits)).not.toContain('Maria');
    expect(JSON.stringify(audits)).not.toContain('Divulgação do tratamento');
    expect(await countClientConsents(w.client.id)).toMatchObject({ total: 1, incomplete: 1 });
  });

  it('recusa assinatura no futuro, menor sem responsável e papel sem consents.manage', async () => {
    const w = await world();
    const future = await rejects(
      createConsentUseCase(w.ctx.gestor, formInput(w.client.ulid, { signedOn: '2999-01-01' })),
      ValidationError,
    );
    expect((future as ValidationError).fieldErrors.signedOn).toEqual([
      CONSENT_MESSAGES.signedOnFuture,
    ]);
    const minor = await rejects(
      createConsentUseCase(w.ctx.gestor, formInput(w.client.ulid, { subjectIsMinor: 'on' })),
      ValidationError,
    );
    expect((minor as ValidationError).fieldErrors.guardianName).toEqual([
      CONSENT_MESSAGES.guardianRequired,
    ]);
    await rejects(createConsentUseCase(w.ctx.criador, formInput(w.client.ulid)), ForbiddenError);
    await rejects(createConsentUseCase(w.ctx.portal, formInput(w.client.ulid)), ForbiddenError);
  });

  it('o termo recebe o arquivo pelo tipo do conteúdo, sem o nome original; MIME falso 415, acima de 10 MB 413, revogado 409', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id, withFile: false });
    await signIn(w.gestor.id);
    const fake = await upload(consent.ulid, Uint8Array.from(Buffer.from('texto qualquer')), {
      'x-filename': encodeURIComponent('termo Maria Paciente.pdf'),
    });
    expect(fake.response.status).toBe(415);
    expect(fake.json.message).toBe(CONSENT_MESSAGES.fileBadType);
    const big = await upload(consent.ulid, pdfBytes(), {
      'content-length': String(11 * 1024 * 1024),
    });
    expect(big.response.status).toBe(413);

    const ok = await upload(consent.ulid, pdfBytes(), {
      'x-filename': encodeURIComponent('termo Maria Paciente.pdf'),
    });
    expect(ok.response.status).toBe(200);
    const [row] = await getDb()
      .select()
      .from(imageConsents)
      .where(eq(imageConsents.id, consent.id));
    expect(row?.filePath).toMatch(
      new RegExp(`^clients/${w.client.id}/autorizacoes/${consent.ulid}/[0-9A-Z]{26}\\.pdf$`),
    );
    expect(row?.filePath).not.toContain('Maria');
    const dir = path.join(storage.root(), `clients/${w.client.id}/autorizacoes/${consent.ulid}`);
    expect(readdirSync(dir).join(' ')).not.toContain('Maria');

    const response = await download(consent.ulid);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain(
      `autorizacao-${consent.ulid}.pdf`,
    );
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const downloads = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.event, 'file_downloaded'));
    expect(downloads).toHaveLength(1);

    await revokeImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, note: null });
    const revoked = await upload(consent.ulid, pdfBytes());
    expect(revoked.response.status).toBe(409);
    expect(revoked.json.message).toBe(CONSENT_MESSAGES.fileRevoked);
  });

  it('o arquivo: sem sessão 401; criador e usuário do portal 403; cliente de outra agência 403', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id, withFile: false });
    await signIn(w.gestor.id);
    expect((await upload(consent.ulid, pdfBytes())).response.status).toBe(200);
    resetFakeRequest();
    expect((await download(consent.ulid)).status).toBe(401);
    await signIn(w.criador.id);
    expect((await download(consent.ulid)).status).toBe(403);
    resetFakeRequest();
    await signIn(w.portal.id);
    expect((await download(consent.ulid)).status).toBe(403);
    const otherGestor = await createUser({
      role: RoleName.Gestor,
      clients: [await createClient()],
    });
    resetFakeRequest();
    await signIn(otherGestor.id);
    expect((await download(consent.ulid)).status).toBe(403);
    await rejects(
      getImageConsent(await contextFor(otherGestor), {
        clientUlid: w.client.ulid,
        consentUlid: consent.ulid,
      }),
      ForbiddenError,
    );
    await rejects(
      getImageConsent(w.ctx.criador, { clientUlid: w.client.ulid, consentUlid: consent.ulid }),
      ForbiddenError,
    );
  });

  it('termo em uso não muda finalidade nem datas, mas o nome pode ser corrigido', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id });
    const media = await createMediaAsset({ clientId: w.client.id });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const post = await createPost({ clientId: w.client.id });
    await attachMediaToPost(post, media);
    const base = {
      consentUlid: consent.ulid,
      subjectKind: 'patient',
      subjectName: 'Nome corrigido',
      purpose: consent.purpose,
      channels: consent.channels,
      signedOn: consent.signedOn,
      validUntil: null,
    };
    const fixed = await updateImageConsent(w.ctx.gestor, base);
    expect(fixed.message).toBe(CONSENT_MESSAGES.updated);
    const error = await rejects(
      updateImageConsent(w.ctx.gestor, { ...base, purpose: 'Outra finalidade qualquer' }),
      ConflictError,
    );
    expect(error.message).toBe(CONSENT_MESSAGES.inUse);
  });
});

describe('autorizações de imagem: ligação, revogação, retirada e exclusão', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('ligar: "Sem classificação" vira Anonimizado; "Sem paciente" 409; mídia de outro cliente 422; o gatilho recusa a ligação entre clientes', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id });
    const unknown = await createMediaAsset({ clientId: w.client.id });
    const none = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.None,
    });
    const foreign = await createMediaAsset({ clientId: (await createClient()).id });

    const linked = await linkConsentMedia(w.ctx.gestor, {
      consentUlid: consent.ulid,
      mediaUlids: [unknown.ulid],
    });
    expect(linked.raised).toBe(1);
    const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, unknown.id));
    expect(row?.patientPresence).toBe(PatientPresence.Anonymized);
    expect(row?.patientPresenceSetBy).toBe(w.gestor.id);

    const refused = await rejects(
      linkConsentMedia(w.ctx.gestor, { consentUlid: consent.ulid, mediaUlids: [none.ulid] }),
      ConflictError,
    );
    expect(refused.message).toBe(CONSENT_MESSAGES.linkNoPatient);
    await rejects(
      linkConsentMedia(w.ctx.gestor, { consentUlid: consent.ulid, mediaUlids: [foreign.ulid] }),
      ValidationError,
    );
    await rejects(
      linkConsentMedia(w.ctx.criador, { consentUlid: consent.ulid, mediaUlids: [unknown.ulid] }),
      ForbiddenError,
    );
    const trigger = await getDb()
      .insert(imageConsentMedia)
      .values({ clientId: w.client.id, imageConsentId: consent.id, mediaAssetId: foreign.id })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(sqlState(trigger)).not.toBeNull();
  });

  it('revogar: aguardando, aprovado e agendado voltam a rascunho com links revogados; publicado vai para a retirada; avisos sem nome', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id, subjectName: SECRET_NAME });
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const states = ['awaitingClient', 'approved', 'scheduled', 'published', 'draft'] as const;
    const created = [];
    for (const state of states) {
      const post = await createPost({ clientId: w.client.id, state });
      await attachMediaToPost(post, media);
      created.push(post);
    }
    const [awaiting, approved, scheduled, published, draft] = created;
    if (!awaiting || !approved || !scheduled || !published || !draft) throw new Error('posts');
    const { link } = await createApprovalLink({ post: awaiting });

    const result = await revokeImageConsent(w.ctx.owner, {
      consentUlid: consent.ulid,
      note: 'Pedido da paciente',
    });
    expect(result.withdrawn.drafted).toBe(3);
    expect(result.takedownCount).toBe(1);
    for (const post of [awaiting, approved, scheduled]) {
      const after = await reload(post);
      expect(after.status).toBe(PostStatus.Draft);
      expect(after.approvalStatus).toBe(ApprovalStatus.Pending);
      expect(after.approvedVersion).toBeNull();
      expect(after.currentVersion).toBe(post.currentVersion + 1);
    }
    expect((await reload(published)).status).toBe(PostStatus.Published);
    expect((await reload(draft)).currentVersion).toBe(draft.currentVersion);
    const [revokedLink] = await getDb()
      .select()
      .from(approvalLinks)
      .where(eq(approvalLinks.id, link.id));
    expect(revokedLink?.revokedAt).not.toBeNull();

    const notes = await getDb().select().from(notifications);
    expect(notes.length).toBeGreaterThan(0);
    expect(JSON.stringify(notes)).not.toContain('Maria');
    expect(sentMail().length).toBeGreaterThan(0);
    expect(JSON.stringify(sentMail())).not.toContain('Maria');
    expect(JSON.stringify(await getDb().select().from(activityLog))).not.toContain('Maria');

    const again = await rejects(
      revokeImageConsent(w.ctx.owner, { consentUlid: consent.ulid, note: null }),
      ConflictError,
    );
    expect(again.message).toBe(CONSENT_MESSAGES.alreadyRevoked);

    const detail = await getImageConsent(w.ctx.gestor, {
      clientUlid: w.client.ulid,
      consentUlid: consent.ulid,
    });
    expect(detail.pendingTakedowns.map((item) => item.postUlid)).toEqual([published.ulid]);

    // Exclusão com retirada pendente: recusada (a lista sairia com o termo).
    const blocked = await rejects(
      deleteImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, confirmation: 'excluir' }),
      ConflictError,
    );
    expect(blocked.message).toBe(CONSENT_MESSAGES.deletePendingTakedown);

    const done = await acknowledgeTakedown(w.ctx.gestor, {
      consentUlid: consent.ulid,
      postUlid: published.ulid,
      note: null,
    });
    expect(done.message).toBe(CONSENT_MESSAGES.takedownDone);
    const twice = await rejects(
      acknowledgeTakedown(w.ctx.gestor, {
        consentUlid: consent.ulid,
        postUlid: published.ulid,
        note: null,
      }),
      ConflictError,
    );
    expect(twice.message).toBe(CONSENT_MESSAGES.takedownAlready);
    const notPending = await rejects(
      acknowledgeTakedown(w.ctx.gestor, {
        consentUlid: consent.ulid,
        postUlid: draft.ulid,
        note: null,
      }),
      ConflictError,
    );
    expect(notPending.message).toBe(CONSENT_MESSAGES.takedownNotPending);

    const wrong = await rejects(
      deleteImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, confirmation: 'apagar' }),
      ValidationError,
    );
    expect(wrong).toBeInstanceOf(ValidationError);
    await deleteImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, confirmation: 'EXCLUIR' });
    expect(
      await getDb().select().from(imageConsents).where(eq(imageConsents.id, consent.id)),
    ).toHaveLength(0);
    expect(
      await getDb()
        .select()
        .from(imageConsentPostTakedowns)
        .where(eq(imageConsentPostTakedowns.imageConsentId, consent.id)),
    ).toHaveLength(0);
    const deletedAudit = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.logName, 'ImageConsent'), eq(activityLog.event, 'deleted')));
    expect(deletedAudit[0]?.properties).toMatchObject({ consent_ulid: consent.ulid });
    await rejects(
      getImageConsent(w.ctx.gestor, { clientUlid: w.client.ulid, consentUlid: consent.ulid }),
      NotFoundError,
    );
  });

  it('excluir apaga a pasta do arquivo depois do commit', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id, withFile: false });
    await signIn(w.gestor.id);
    expect((await upload(consent.ulid, pdfBytes())).response.status).toBe(200);
    const dir = path.join(storage.root(), `clients/${w.client.id}/autorizacoes/${consent.ulid}`);
    expect(existsSync(dir)).toBe(true);
    await deleteImageConsent(w.ctx.gestor, { consentUlid: consent.ulid, confirmation: 'excluir' });
    expect(existsSync(dir)).toBe(false);
  });

  it('desligar: mídia publicada com o termo 409; post aguardando com a mídia sem outro termo volta a rascunho', async () => {
    const w = await world();
    const consent = await createImageConsent({ clientId: w.client.id });
    const media = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    await linkImageConsentMedia({ consent, mediaAsset: media });
    const awaiting = await createPost({ clientId: w.client.id, state: 'awaitingClient' });
    await attachMediaToPost(awaiting, media);

    const published = await createPost({ clientId: w.client.id, state: 'published' });
    const publishedMedia = await createMediaAsset({
      clientId: w.client.id,
      patientPresence: PatientPresence.Anonymized,
    });
    await linkImageConsentMedia({ consent, mediaAsset: publishedMedia });
    await attachMediaToPost(published, publishedMedia);
    const refused = await rejects(
      unlinkConsentMedia(w.ctx.gestor, {
        consentUlid: consent.ulid,
        mediaUlid: publishedMedia.ulid,
      }),
      ConflictError,
    );
    expect(refused.message).toBe(CONSENT_MESSAGES.unlinkPublished);

    const result = await unlinkConsentMedia(w.ctx.gestor, {
      consentUlid: consent.ulid,
      mediaUlid: media.ulid,
    });
    expect(result.withdrawn.drafted).toBe(1);
    expect((await reload(awaiting)).status).toBe(PostStatus.Draft);
    const again = await rejects(
      unlinkConsentMedia(w.ctx.gestor, { consentUlid: consent.ulid, mediaUlid: media.ulid }),
      ConflictError,
    );
    expect(again.message).toBe(CONSENT_MESSAGES.unlinkNotLinked);
  });

  it('contagem por situação no fuso do cliente (para a C2)', async () => {
    const w = await world();
    await createImageConsent({ clientId: w.client.id });
    await createImageConsent({ clientId: w.client.id, withFile: false });
    await createImageConsent({ clientId: w.client.id, revokedAt: new Date() });
    await createImageConsent({
      clientId: w.client.id,
      signedOn: '2026-01-01',
      validUntil: '2026-01-31',
    });
    expect(await countClientConsents(w.client.id)).toEqual({
      total: 4,
      valid: 1,
      incomplete: 1,
      revoked: 1,
      expired: 1,
    });
  });
});

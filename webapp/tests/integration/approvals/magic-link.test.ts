import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks, clientSettings, clients, mediaAssets, posts } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { decideByMagicLink, decideFromPortal } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { issueBatchLink } from '@/server/modules/approvals/links';
import { openMagicLinkBatch, openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { MagicLinkUnavailableError } from '@/server/modules/approvals/magic-link-errors';
import { resolveApprovalMedia } from '@/server/modules/approvals/media';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import type { MagicLinkPageView, MagicLinkPostView } from '@/shared/approvals-view';
import { ApprovalStatus, DecisionChannel, PostStatus } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  approvalScenario,
  approvalsOf,
  commentsOf,
  linksOf,
  mediaUlidsOf,
  notificationsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createComment,
  createPost,
  daysFromNow,
  randomAlphanumeric,
} from '../../helpers/factories';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage, webp } from '../../helpers/media';

/**
 * Link mágico (MagicLinkApprovalTest e o resto da paridade): abrir sem
 * login, validade, decisão nos três tipos, concorrência entre canais,
 * publicação automática, isolamento e a conversa sem os internos.
 */

const IP = '203.0.113.50';
const T0 = new Date('2026-03-10T15:00:00.000Z');

function expectPost(view: MagicLinkPageView): MagicLinkPostView {
  expect(view.kind).toBe('post');
  return view as MagicLinkPostView;
}

async function sentScenario(options: Parameters<typeof approvalScenario>[0] = {}) {
  const s = await approvalScenario(options);
  const post = await readyPost(s.client.id, s.account.id, {
    caption: 'Peça para aprovação',
    scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
  });
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
  const token = tokenOf(sent.links[0]?.url ?? '');
  return { ...s, post, token };
}

describe('link mágico: abrir', () => {
  useInlineMail();
  setupTemporaryStorage('rj-approval-');

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('abre sem login com legenda, data, formato, prazo e as mídias assinadas; conta um uso (APROVACAO-109, 110, 033)', async () => {
    const s = await sentScenario();
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    expect(view.caption).toBe('Peça para aprovação');
    // 21:00 UTC = 18:00 em São Paulo.
    expect(view.scheduledLabel).toBe('15/03/2026 18:00');
    expect(view.typeLabel).toBe('Imagem no feed');
    expect(view.pending).toEqual({ dueLabel: '12/03/2026 12:00' });
    expect(view.recipientName).toBe('Marcos da Acme');
    expect(view.brand).toMatchObject({ clientName: 'Acme Café', initial: 'A', logoUrl: null });
    expect(view.media).toHaveLength(1);
    expect(view.media[0]?.previewUrl).toMatch(/^\/aprovar\/midia\//);
    const [link] = await linksOf(s.post);
    expect(link?.usedCount).toBe(1);
    expect(link?.lastUsedAt).toEqual(T0);
  });

  it('a mídia assinada serve o preview do cliente do link; adulterada, vencida ou de link revogado não (APROVACAO-105, 210)', async () => {
    const s = await sentScenario();
    const [ulid] = await mediaUlidsOf(s.post);
    const relative = `clients/${s.client.id}/derivados/${ulid}-preview.webp`;
    const absolute = path.join(process.env.STORAGE_PATH ?? '', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, await webp(64, 64));
    await getDb()
      .update(mediaAssets)
      .set({ localPreviewPath: relative })
      .where(eq(mediaAssets.ulid, ulid ?? ''));
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    const signed = decodeURIComponent((view.media[0]?.previewUrl ?? '').split('/').at(-1) ?? '');
    const ok = await resolveApprovalMedia(signed, T0);
    expect(ok).toMatchObject({ ok: true, contentType: 'image/webp', relativePath: relative });
    expect(await resolveApprovalMedia(`${signed}x`, T0)).toEqual({ ok: false, status: 404 });
    expect(await resolveApprovalMedia(signed, new Date(T0.getTime() + 3 * 60 * 60 * 1000))).toEqual(
      { ok: false, status: 410 },
    );
    await getDb().update(approvalLinks).set({ revokedAt: T0 });
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 404 });
  });

  it('a URL assinada leva o ULID do link, nunca o id inteiro; post editado ou excluído → 410 (MIDIA-270, APROVACAO-105)', async () => {
    const s = await sentScenario();
    const [ulid] = await mediaUlidsOf(s.post);
    const relative = `clients/${s.client.id}/derivados/${ulid}-preview.webp`;
    const absolute = path.join(process.env.STORAGE_PATH ?? '', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, await webp(64, 64));
    await getDb()
      .update(mediaAssets)
      .set({ localPreviewPath: relative })
      .where(eq(mediaAssets.ulid, ulid ?? ''));
    const [link] = await linksOf(s.post);
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    const signed = decodeURIComponent((view.media[0]?.previewUrl ?? '').split('/').at(-1) ?? '');
    // O corpo da assinatura é JSON em base64url, que qualquer um lê: nada de id sequencial.
    const body = JSON.parse(Buffer.from(signed.split('.')[0] ?? '', 'base64url').toString('utf8'));
    expect(body.d).toMatchObject({ k: 'm', l: link?.ulid, a: ulid });
    expect(JSON.stringify(body.d)).not.toMatch(/:\s*\d+[,}]/);
    expect(await resolveApprovalMedia(signed, T0)).toMatchObject({ ok: true });

    // O post editado em "Aguardando cliente" (a edição não revoga o link): a mídia da
    // versão antiga deixa de sair pela URL já entregue.
    await getDb().update(posts).set({ currentVersion: 2 }).where(eq(posts.id, s.post.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 410 });
    await getDb()
      .update(posts)
      .set({ currentVersion: 1, deletedAt: T0 })
      .where(eq(posts.id, s.post.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 410 });
  });

  it('cliente arquivado: a mídia assinada já entregue deixa de sair (404, como a logo e a tela)', async () => {
    const s = await sentScenario();
    const [ulid] = await mediaUlidsOf(s.post);
    const relative = `clients/${s.client.id}/derivados/${ulid}-preview.webp`;
    const absolute = path.join(process.env.STORAGE_PATH ?? '', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, await webp(64, 64));
    await getDb()
      .update(mediaAssets)
      .set({ localPreviewPath: relative })
      .where(eq(mediaAssets.ulid, ulid ?? ''));
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    const signed = decodeURIComponent((view.media[0]?.previewUrl ?? '').split('/').at(-1) ?? '');
    expect(await resolveApprovalMedia(signed, T0)).toMatchObject({ ok: true });
    await getDb().update(clients).set({ deletedAt: T0 }).where(eq(clients.id, s.client.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 404 });
    await expect(openMagicLinkPost(s.token, { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('link de lote: a mídia sai só enquanto o post dela aguarda o cliente; decidido → 410; cliente arquivado → 404', async () => {
    const s = await approvalScenario();
    const waiting = await readyPost(s.client.id, s.account.id, {
      state: 'awaitingClient',
      caption: 'Capa que aguarda',
    });
    const [ulid] = await mediaUlidsOf(waiting);
    const relative = `clients/${s.client.id}/derivados/${ulid}-thumb.webp`;
    const absolute = path.join(process.env.STORAGE_PATH ?? '', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, await webp(32, 32));
    await getDb()
      .update(mediaAssets)
      .set({ localThumbPath: relative })
      .where(eq(mediaAssets.ulid, ulid ?? ''));
    const issued = await getDb().transaction((tx) =>
      issueBatchLink(tx, {
        clientId: s.client.id,
        recipient: null,
        createdBy: null,
        deadlineHours: 48,
        now: T0,
      }),
    );
    const view = await openMagicLinkBatch(tokenOf(issued.url), { ip: IP, now: T0 });
    if (view.kind !== 'batch') throw new Error(`esperava o lote, veio ${view.kind}`);
    const signed = decodeURIComponent(
      (view.posts[0]?.cover?.thumbUrl ?? '').split('/').at(-1) ?? '',
    );
    expect(await resolveApprovalMedia(signed, T0)).toMatchObject({
      ok: true,
      relativePath: relative,
    });
    // Decidido (sai da tela do lote): a URL já entregue não serve mais a capa.
    await getDb()
      .update(posts)
      .set({ status: PostStatus.Approved })
      .where(eq(posts.id, waiting.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 410 });
    // De volta ao cliente, sai de novo; excluído, não.
    await getDb()
      .update(posts)
      .set({ status: PostStatus.AwaitingClient })
      .where(eq(posts.id, waiting.id));
    expect(await resolveApprovalMedia(signed, T0)).toMatchObject({ ok: true });
    await getDb().update(posts).set({ deletedAt: T0 }).where(eq(posts.id, waiting.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 410 });
    await getDb().update(posts).set({ deletedAt: null }).where(eq(posts.id, waiting.id));
    await getDb().update(clients).set({ deletedAt: T0 }).where(eq(clients.id, s.client.id));
    expect(await resolveApprovalMedia(signed, T0)).toEqual({ ok: false, status: 404 });
  });

  it('a logo do cliente aparece também na tela "Link indisponível" (revogado ou vencido)', async () => {
    const s = await sentScenario();
    const relative = `clients/${s.client.id}/logo-teste.webp`;
    const absolute = path.join(process.env.STORAGE_PATH ?? '', relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, await webp(32, 32));
    await getDb().update(clients).set({ logoPath: relative }).where(eq(clients.id, s.client.id));
    await getDb().update(approvalLinks).set({ revokedAt: T0 });
    const view = await openMagicLinkPost(s.token, { ip: IP, now: T0 });
    expect(view.kind).toBe('unavailable');
    const logo = decodeURIComponent((view.brand?.logoUrl ?? '').split('/').at(-1) ?? '');
    expect(await resolveApprovalMedia(logo, T0)).toMatchObject({
      ok: true,
      relativePath: relative,
      contentType: 'image/webp',
    });
  });

  it('token inexistente ou malformado → 404 (APROVACAO-237, APROVACAO-117)', async () => {
    await expect(openMagicLinkPost('z'.repeat(64), { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(openMagicLinkPost('lixo', { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('indisponível: revogado, vencido (no segundo exato), esgotado e versão antiga, sem contar uso (APROVACAO-116, 233, 234, 306)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    const cases = [
      [{ revokedAt: T0 }, 'Este link foi revogado pela agência.'],
      [{ expiresAt: T0 }, 'Este link expirou.'],
      [{ usedCount: 20 }, 'Este link atingiu o limite de usos.'],
      [{ boundVersion: 0 }, 'O post foi alterado depois que este link foi enviado.'],
    ] as const;
    for (const [attrs, reason] of cases) {
      const { link, token } = await createApprovalLink({ post, ...attrs });
      const view = await openMagicLinkPost(token, { ip: IP, now: T0 });
      expect(view).toMatchObject({ kind: 'unavailable', reason });
      const [after] = await getDb()
        .select()
        .from(approvalLinks)
        .where(eq(approvalLinks.id, link.id));
      expect(after?.usedCount).toBe(link.usedCount);
    }
  });

  it('link de lote aberto como post → 404; post excluído → 404, mas inutilizável mostra o motivo (APROVACAO-117, 281, 194)', async () => {
    const s = await approvalScenario();
    const batch = await createApprovalLink({ post: null, clientId: s.client.id });
    await expect(openMagicLinkPost(batch.token, { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    const usable = await createApprovalLink({ post });
    const expired = await createApprovalLink({ post, expiresAt: T0 });
    await getDb().update(posts).set({ deletedAt: T0 }).where(eq(posts.id, post.id));
    await expect(openMagicLinkPost(usable.token, { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(await openMagicLinkPost(expired.token, { ip: IP, now: T0 })).toMatchObject({
      kind: 'unavailable',
    });
  });

  it('20 usos: a 20ª abertura vale, a 21ª é "limite de usos"; aberturas simultâneas não passam do limite (APROVACAO-190, APROVACAO-304)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    const { link, token } = await createApprovalLink({ post, usedCount: 17 });
    const views = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        openMagicLinkPost(token, { ip: `203.0.113.${100 + i}`, now: T0 }),
      ),
    );
    expect(views.filter((view) => view.kind === 'post')).toHaveLength(3);
    expect(views.filter((view) => view.kind === 'unavailable')).toHaveLength(2);
    const [after] = await getDb().select().from(approvalLinks).where(eq(approvalLinks.id, link.id));
    expect(after?.usedCount).toBe(20);
  });

  it('limite de 10 requisições por hora por IP: a 11ª vê "Muitas tentativas", até uma hora (APROVACAO-106, APROVACAO-322)', async () => {
    const s = await sentScenario();
    for (let i = 0; i < 10; i++) {
      expect((await openMagicLinkPost(s.token, { ip: IP, now: T0 })).kind).toBe('post');
    }
    const blocked = await openMagicLinkPost(s.token, { ip: IP, now: T0 });
    expect(blocked).toEqual({
      kind: 'throttled',
      brand: null,
      message: APPROVAL_MESSAGES.tooManyRequests,
    });
    expect(APPROVAL_MESSAGES.tooManyRequests).toContain('até uma hora');
    // Outro IP continua abrindo: a chave é por IP.
    expect((await openMagicLinkPost(s.token, { ip: '198.51.100.7', now: T0 })).kind).toBe('post');
  });

  it('a conversa mostra só os comentários do cliente, do mais novo para o mais antigo (APROVACAO-103, 114, 060)', async () => {
    const s = await sentScenario();
    await createComment({
      post: s.post,
      body: 'SEGREDO DA AGENCIA',
      internal: true,
      createdAt: new Date('2026-03-10T10:00:00Z'),
    });
    await createComment({
      post: s.post,
      body: 'Recado para o cliente',
      guestName: null,
      createdAt: new Date('2026-03-10T11:00:00Z'),
    });
    await createComment({
      post: s.post,
      body: 'Outro recado',
      guestName: 'Visitante',
      createdAt: new Date('2026-03-10T12:00:00Z'),
    });
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    expect(view.comments.map((comment) => comment.body)).toEqual([
      'Outro recado',
      'Recado para o cliente',
    ]);
    expect(view.comments.map((comment) => comment.authorName)).toEqual(['Visitante', 'Convidado']);
    expect(JSON.stringify(view)).not.toContain('SEGREDO');
  });

  it('tela do lote: só link de lote, posts aguardando por data (sem data primeiro) e vazio (APROVACAO-118, 119, 191, 295)', async () => {
    const s = await approvalScenario();
    const later = await readyPost(s.client.id, s.account.id, {
      state: 'awaitingClient',
      caption: 'Depois',
      scheduledAt: daysFromNow(20),
    });
    const noDate = await readyPost(s.client.id, s.account.id, {
      state: 'awaitingClient',
      caption: 'Sem data',
      scheduledAt: null,
    });
    await readyPost(s.client.id, s.account.id, { state: 'draft', caption: 'Rascunho' });
    const other = await createClient();
    await createPost({ clientId: other.id, state: 'awaitingClient', caption: 'De outro cliente' });
    const issued = await getDb().transaction((tx) =>
      issueBatchLink(tx, {
        clientId: s.client.id,
        recipient: null,
        createdBy: null,
        deadlineHours: 48,
        now: T0,
      }),
    );
    expect(issued.link.maxUses).toBe(50);
    const view = await openMagicLinkBatch(tokenOf(issued.url), { ip: IP, now: T0 });
    expect(view.kind).toBe('batch');
    if (view.kind !== 'batch') return;
    expect(view.posts.map((item) => item.postUlid)).toEqual([noDate.ulid, later.ulid]);
    expect(view.posts[0]?.metaLabel).toBe('Imagem no feed · data a combinar');
    // Link pessoal de um post não abre o lote (no Laravel mostrava todos os pendentes).
    const single = await createApprovalLink({ post: later });
    await expect(openMagicLinkBatch(single.token, { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('link mágico: decidir', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('aprova sem login em dois toques, presa à versão da tela (APROVACAO-229, 038, 040, 100)', async () => {
    const s = await sentScenario();
    expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    const result = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'approved' },
      T0,
    );
    expect(result.message).toBe('Aprovado. A equipe já foi avisada.');
    expect(result.data).toMatchObject({ decision: 'approved', statusLabel: 'Aprovado' });
    const post = await reloadPost(s.post);
    expect(post).toMatchObject({
      status: PostStatus.Approved,
      approvalStatus: ApprovalStatus.Approved,
      approvedVersion: 1,
    });
    const [approval] = await approvalsOf(s.post);
    expect(approval).toMatchObject({
      status: ApprovalStatus.Approved,
      postVersion: 1,
      decidedVia: DecisionChannel.MagicLink,
      decidedBy: null,
      decidedByName: 'Marcos da Acme',
      decidedAt: T0,
      decisionNote: null,
    });
    // Abrir + decidir = 2 usos (no Laravel, 3).
    expect((await linksOf(s.post))[0]?.usedCount).toBe(2);
    // Aprovar sem nota não cria comentário.
    expect(await commentsOf(s.post)).toHaveLength(0);
    // A equipe (gestor e criador vinculados) recebe "decidiu"; o aprovador não (APROVACAO-042, 159 a 161).
    const [mail] = mailsTo(s.gestor.email);
    expect(mail?.subject).toBe('Marcos da Acme aprovou um post — Acme Café');
    expect(mail?.text).toContain('Cliente: Acme Café');
    expect(mail?.text).toContain('Post: Peça para aprovação');
    expect(mail?.text).toContain('Versão decidida: 1');
    expect(mail?.text).toContain(`/painel/posts/${s.post.ulid}`);
    expect(mailsTo(s.criador.email)).toHaveLength(1);
    expect(mailsTo(s.approver?.email ?? '').map((m) => m.template)).toEqual(['approval-requested']);
    const [row] = await notificationsOf(s.gestor.id);
    expect(row?.type).toBe('ApprovalDecided');
    expect(row?.data).toEqual({
      tipo: 'aprovacao_decidida',
      post_id: s.post.id,
      post_ulid: s.post.ulid,
      decisao: 'approved',
      nota: null,
      cliente: 'Acme Café',
    });
  });

  it('reprovar exige motivo; ajustes exige recado; só espaços conta como vazio (APROVACAO-230, 036, 075, 076)', async () => {
    const s = await sentScenario();
    for (const [decision, message] of [
      ['rejected', APPROVAL_MESSAGES.rejectNeedsReason],
      ['changes_requested', APPROVAL_MESSAGES.changesNeedNote],
    ] as const) {
      const error = await decideByMagicLink(
        s.token,
        { postUlid: s.post.ulid, decision, note: '   ' },
        T0,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors.note).toEqual([message]);
    }
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
    expect((await linksOf(s.post))[0]?.usedCount).toBe(0);
  });

  it('pedido de ajuste vira comentário visível ao cliente, com o nome digitado (APROVACAO-231, 039, 216)', async () => {
    const s = await sentScenario();
    const result = await decideByMagicLink(
      s.token,
      {
        postUlid: s.post.ulid,
        decision: 'changes_requested',
        note: 'Troque a foto da capa,\npor favor.',
        name: 'Marcos',
      },
      T0,
    );
    expect(result.message).toBe('Ajuste solicitado. A equipe recebeu o seu recado.');
    expect((await reloadPost(s.post)).status).toBe(PostStatus.ChangesRequested);
    const [comment] = await commentsOf(s.post);
    expect(comment).toMatchObject({
      body: 'Troque a foto da capa,\npor favor.',
      isInternal: false,
      guestName: 'Marcos',
      userId: null,
      postVersion: 1,
    });
    expect(result.data.comments.map((item) => item.body)).toEqual([
      'Troque a foto da capa,\npor favor.',
    ]);
    const [mail] = mailsTo(s.gestor.email);
    expect(mail?.subject).toBe('Marcos pediu ajustes em um post — Acme Café');
    expect(mail?.text).toContain('Troque a foto da capa,\npor favor.');
    expect(mail?.html).toContain('white-space:pre-line');
  });

  it('reprovar com motivo; o nome em branco fica "Cliente" num link sem destinatário (APROVACAO-216)', async () => {
    const s = await sentScenario({ approvers: 0 });
    const result = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'rejected', note: 'Fora da identidade', name: '  ' },
      T0,
    );
    expect(result.message).toBe('Reprovado. A equipe recebeu o seu motivo.');
    expect((await approvalsOf(s.post))[0]?.decidedByName).toBe('Cliente');
    expect(mailsTo(s.gestor.email)[0]?.subject).toBe('Cliente reprovou um post — Acme Café');
  });

  it('segunda decisão no mesmo post é recusada (APROVACAO-238, APROVACAO-188)', async () => {
    const s = await sentScenario();
    await decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0);
    const error = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'rejected', note: 'mudei de ideia' },
      T0,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.decision).toEqual([
      APPROVAL_MESSAGES.notAwaiting,
    ]);
    // A tela do link passa a dizer "já foi decidido".
    const view = expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    expect(view.pending).toBeNull();
    expect(view.statusLabel).toBe('Aprovado');
  });

  it('decisão simultânea pelo link e pelo portal grava uma vez só (APROVACAO-307)', async () => {
    const s = await sentScenario();
    const results = await Promise.allSettled([
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0),
      decideFromPortal(
        s.ctx.approver ?? s.ctx.gestor,
        { postUlid: s.post.ulid, decision: 'rejected', note: 'Não gostei' },
        T0,
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected') as PromiseRejectedResult;
    expect(failure.reason).toBeInstanceOf(DomainError);
    expect([APPROVAL_MESSAGES.notAwaiting, APPROVAL_MESSAGES.alreadyDecided]).toContain(
      (failure.reason as DomainError).message,
    );
    const rows = await approvalsOf(s.post);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).not.toBe(ApprovalStatus.Pending);
    expect((await commentsOf(s.post)).length).toBeLessThanOrEqual(1);
    expect(mailsTo(s.gestor.email)).toHaveLength(1);
  });

  it('duplo envio pelo link conta uma decisão e um uso', async () => {
    const s = await sentScenario();
    const results = await Promise.allSettled([
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0),
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((await linksOf(s.post))[0]?.usedCount).toBe(1);
    expect(mailsTo(s.gestor.email)).toHaveLength(1);
  });

  it('publicação automática: aprovar agenda; sem data, a data vira agora no minuto (APROVACAO-239, 044, 045)', async () => {
    const s = await sentScenario({ client: { settings: { autoPublishOnApproval: true } } });
    await decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0);
    expect(await reloadPost(s.post)).toMatchObject({
      status: PostStatus.Scheduled,
      approvedVersion: 1,
      scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
    });
    const undated = await readyPost(s.client.id, s.account.id, { scheduledAt: null });
    // Sem data: a lista de bloqueios não barra (POSTS-305).
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: undated.ulid }, T0);
    const at = new Date('2026-03-10T15:07:42.123Z');
    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: undated.ulid, decision: 'approved' },
      at,
    );
    expect(await reloadPost(undated)).toMatchObject({
      status: PostStatus.Scheduled,
      scheduledAt: new Date('2026-03-10T15:07:00.000Z'),
    });
  });

  it('sem publicação automática o post fica "Aprovado" (APROVACAO-046, APROVACAO-208)', async () => {
    const s = await sentScenario();
    await getDb().delete(clientSettings);
    await decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0);
    expect((await reloadPost(s.post)).status).toBe(PostStatus.Approved);
  });

  it('post de outro cliente → 404; outro post do mesmo cliente → 403; nada muda (APROVACAO-235, 098, 099)', async () => {
    const s = await sentScenario();
    const other = await createClient();
    const foreign = await createPost({ clientId: other.id, state: 'awaitingClient' });
    await expect(
      decideByMagicLink(s.token, { postUlid: foreign.ulid, decision: 'approved' }, T0),
    ).rejects.toBeInstanceOf(NotFoundError);
    const sibling = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    await expect(
      decideByMagicLink(s.token, { postUlid: sibling.ulid, decision: 'approved' }, T0),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reloadPost(foreign)).status).toBe(PostStatus.AwaitingClient);
    expect((await reloadPost(sibling)).status).toBe(PostStatus.AwaitingClient);
  });

  it('link indisponível na decisão → 410 com o motivo, antes de validar (APROVACAO-081, APROVACAO-233)', async () => {
    const s = await sentScenario();
    await getDb().update(approvalLinks).set({ expiresAt: T0 });
    const error = await decideByMagicLink(s.token, { decision: 'nada' }, T0).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MagicLinkUnavailableError);
    expect((error as MagicLinkUnavailableError).status).toBe(410);
    expect((error as MagicLinkUnavailableError).message).toBe('Este link expirou.');
  });

  it('cliente arquivado: a tela e a decisão respondem 404, nada é gravado e ninguém é avisado', async () => {
    const s = await sentScenario();
    await getDb().update(clients).set({ deletedAt: T0 }).where(eq(clients.id, s.client.id));
    await expect(openMagicLinkPost(s.token, { ip: IP, now: T0 })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const error = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'approved' },
      T0,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(NotFoundError);
    expect((error as NotFoundError).message).toBe(APPROVAL_MESSAGES.magicLinkGone);
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
    expect((await approvalsOf(s.post))[0]?.status).toBe(ApprovalStatus.Pending);
    expect(mailsTo(s.gestor.email)).toHaveLength(0);
    expect((await linksOf(s.post))[0]?.usedCount).toBe(0);
  });

  it('editar o post com o link aberto: a decisão recebe "alterado" e nada é gravado (APROVACAO-232, POSTS-300)', async () => {
    const s = await sentScenario();
    expectPost(await openMagicLinkPost(s.token, { ip: IP, now: T0 }));
    await savePostDraft(
      s.ctx.gestor,
      {
        postUlid: s.post.ulid,
        expectedVersion: '1',
        type: 'feed_image',
        caption: 'Legenda nova',
        socialAccount: s.account.ulid,
        media: await mediaUlidsOf(s.post),
        scheduledAt: '2026-03-15T18:00',
      },
      { mode: 'save' },
    );
    expect(await openMagicLinkPost(s.token, { ip: IP, now: T0 })).toMatchObject({
      kind: 'unavailable',
      reason: 'O post foi alterado depois que este link foi enviado.',
    });
    const error = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'approved' },
      T0,
    ).catch((caught: unknown) => caught);
    expect((error as MagicLinkUnavailableError).status).toBe(410);
    expect((await approvalsOf(s.post))[0]?.status).toBe(ApprovalStatus.Pending);
  });

  it('editar depois de aprovado revoga os links, volta ao cliente sem pedido; reenviar abre o pedido da versão nova (APROVACAO-250, 053, 334, POSTS-228)', async () => {
    const s = await sentScenario();
    await decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, T0);
    await savePostDraft(
      s.ctx.gestor,
      {
        postUlid: s.post.ulid,
        expectedVersion: '1',
        type: 'feed_image',
        caption: 'Legenda corrigida',
        socialAccount: s.account.ulid,
        media: await mediaUlidsOf(s.post),
        scheduledAt: '2026-03-15T18:00',
      },
      { mode: 'save' },
    );
    expect(await reloadPost(s.post)).toMatchObject({
      status: PostStatus.AwaitingClient,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      currentVersion: 2,
    });
    const [link] = await linksOf(s.post);
    expect(link?.revokedAt).not.toBeNull();
    // A causa é a edição: o motivo é "alterado", não "revogado pela agência".
    expect(await openMagicLinkPost(s.token, { ip: IP, now: T0 })).toMatchObject({
      kind: 'unavailable',
      reason: 'O post foi alterado depois que este link foi enviado.',
    });
    // Nenhum pedido novo nem e-mail até alguém reenviar.
    expect(await approvalsOf(s.post)).toHaveLength(1);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);
    const resent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, T0);
    expect(resent.approvalCreated).toBe(true);
    expect((await approvalsOf(s.post)).at(-1)?.postVersion).toBe(2);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(2);
  });

  it('decisão pelo portal: canal portal, quem decidiu; client_viewer, criador e gestor não decidem (APROVACAO-228, 221, 088)', async () => {
    const s = await sentScenario();
    for (const ctx of [s.ctx.viewer, s.ctx.criador, s.ctx.gestor]) {
      await expect(
        decideFromPortal(ctx, { postUlid: s.post.ulid, decision: 'approved' }, T0),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
    const result = await decideFromPortal(
      s.ctx.approver ?? s.ctx.gestor,
      { postUlid: s.post.ulid, decision: 'approved', note: 'Lindo!' },
      T0,
    );
    expect(result.message).toBe('Decisão registrada. A equipe foi avisada.');
    const [approval] = await approvalsOf(s.post);
    expect(approval).toMatchObject({
      decidedVia: DecisionChannel.Portal,
      decidedBy: s.approver?.id,
      decidedByName: 'Marcos da Acme',
    });
    // Aprovar com nota também grava o comentário, com o usuário (APROVACAO-215).
    const [comment] = await commentsOf(s.post);
    expect(comment).toMatchObject({ userId: s.approver?.id, guestName: null, isInternal: false });
  });

  it('o link de um cliente nunca decide pelo portal de outro: isolamento por ULID (403)', async () => {
    const s = await sentScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    await expect(
      decideFromPortal(
        other.ctx.approver ?? other.ctx.gestor,
        { postUlid: s.post.ulid, decision: 'approved' },
        T0,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('nota com NUL não dá 500; acima de 2000 caracteres volta com mensagem (APROVACAO-072, 327)', async () => {
    const s = await sentScenario();
    const tooLong = await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'rejected', note: 'a'.repeat(2001) },
      T0,
    ).catch((caught: unknown) => caught);
    expect((tooLong as ValidationError).fieldErrors.note).toEqual([APPROVAL_MESSAGES.noteTooLong]);
    await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: 'rejected', note: 'Mot\u0000ivo' },
      T0,
    );
    expect((await commentsOf(s.post))[0]?.body).toBe('Motivo');
  });

  it('token em claro nunca chega ao banco (APROVACAO-236)', async () => {
    const token = randomAlphanumeric(64);
    const { link } = await createApprovalLink({ token });
    expect(link.token).not.toBe(token);
    const all = await getDb().select().from(approvalLinks);
    expect(JSON.stringify(all)).not.toContain(token);
  });
});

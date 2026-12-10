import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import type { RequestContext } from '@/server/authz/context';
import { getDb, getPool } from '@/server/db/client';
import { approvalLinks, posts } from '@/server/db/schema';
import { DomainError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import {
  saveAndSubmitForApproval,
  submitPostForApproval,
} from '@/server/modules/approvals/actions/submit';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { reschedulePost } from '@/server/modules/posts/actions/reschedule-post';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { autosaveAction } from '@/server/modules/posts/form-actions';
import { getEditPostPage } from '@/server/modules/posts/queries';
import { PostStatus } from '@/shared/enums';
import type { ComposerData } from '@/shared/posts-view';
import { POST_FORM_FIELDS, type PostComposerInput } from '@/shared/schemas/posts';
import { approvalScenario, linksOf, readyPost, reloadPost, tokenOf } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createCampaign } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Token de concorrência do post (`lock_version`, B-06 a B-08; ARQUITETURA §18): o trigger
 * do banco soma 1 em todo UPDATE do post, o composer manda o valor que recebeu e o
 * salvamento recusa com 409 quando o post foi gravado depois que a tela abriu — também
 * quando a gravação não criou versão (troca só de campanha, envio, aprovação que agendou,
 * reagendamento). Cada "composer aberto" aqui é o `getEditPostPage` real, e o formulário
 * leva exatamente os campos que a tela manda.
 */

const T0 = new Date('2026-03-10T15:00:00.000Z');
const T1 = new Date('2026-03-10T16:07:42.123Z');
let ipSeq = 0;

function nextIp(): string {
  ipSeq += 1;
  return `203.0.113.${ipSeq}`;
}

/** O formulário que o composer aberto manda (os campos ocultos e o que a tela mostra). */
function composerForm(
  screen: ComposerData,
  overrides: Partial<PostComposerInput> = {},
): PostComposerInput {
  const post = screen.post;
  if (post === null) {
    throw new Error('composer sem post');
  }
  return {
    clientUlid: screen.client.ulid,
    postUlid: post.ulid,
    expectedVersion: String(post.version),
    expectedLockVersion: String(post.lockVersion),
    type: screen.initial.type,
    caption: screen.initial.caption,
    firstComment: screen.initial.firstComment,
    socialAccount: screen.initial.socialAccount,
    campaign: screen.initial.campaign,
    scheduledAt: screen.initial.scheduledAt,
    media: screen.initial.media.map((item) => item.ulid),
    ...overrides,
  };
}

async function conflict(promise: Promise<unknown>): Promise<DomainError> {
  const error = await promise.then(
    () => {
      throw new Error('Esperava a recusa por edição simultânea (409), mas o salvamento passou.');
    },
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(DomainError);
  expect(error).toMatchObject({ status: 409, code: 'post_version_conflict' });
  // Neutra quanto à causa (VS-03): também a própria aba (envio e o Voltar do navegador).
  expect((error as DomainError).message).toContain(
    'Este post mudou depois que esta tela abriu, em outra aba, por outra pessoa, por um envio para aprovação ou por uma decisão do cliente',
  );
  expect((error as DomainError).message).toContain('Recarregue a página');
  expect((error as DomainError).message).toContain('continua na tela para você copiar');
  return error as DomainError;
}

async function open(ctx: RequestContext, ulid: string): Promise<ComposerData> {
  return getEditPostPage(ctx, ulid);
}

describe('token de concorrência do post (lock_version)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o trigger soma 1 em todo UPDATE, inclusive em SQL à mão, e ignora o valor que o UPDATE tenta gravar', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    expect(post.lockVersion).toBe(0);
    const pool = getPool();
    await pool.query('update posts set caption = $1 where id = $2', ['Outra legenda', post.id]);
    expect((await reloadPost(post)).lockVersion).toBe(1);
    await pool.query('update posts set lock_version = 0 where id = $1', [post.id]);
    expect((await reloadPost(post)).lockVersion).toBe(2);
    await getDb().update(posts).set({ lockVersion: 500 }).where(eq(posts.id, post.id));
    expect((await reloadPost(post)).lockVersion).toBe(3);
  });

  it('B-06: a troca só de campanha em outra janela não cria versão, mas a janela antiga recebe 409 em vez de devolver a campanha anterior', async () => {
    const s = await approvalScenario();
    const c1 = await createCampaign({ clientId: s.client.id, name: 'Campanha de março' });
    const c2 = await createCampaign({ clientId: s.client.id, name: 'Campanha de abril' });
    const post = await readyPost(s.client.id, s.account.id, { campaignId: c1.id });
    const tabGestor = await open(s.ctx.gestor, post.ulid);
    const tabCriador = await open(s.ctx.criador, post.ulid);
    expect(tabCriador.initial.campaign).toBe(c1.ulid);

    // O gestor troca só a campanha (salvamento automático): continua na versão 1.
    const saved = await savePostDraft(
      s.ctx.gestor,
      composerForm(tabGestor, { campaign: c2.ulid }),
      {
        mode: 'autosave',
      },
    );
    expect(saved).toMatchObject({ versionCreated: false });
    expect(saved.post).toMatchObject({ currentVersion: 1, campaignId: c2.id });
    expect(saved.post.lockVersion).toBeGreaterThan(tabGestor.post?.lockVersion ?? 0);

    // A criadora, com a mesma versão na tela, corrige a legenda: 409, nada sobrescrito.
    const error = await conflict(
      savePostDraft(s.ctx.criador, composerForm(tabCriador, { caption: 'Legenda corrigida' }), {
        mode: 'autosave',
      }),
    );
    expect(error.message).toContain('agora está na versão 1, com a situação "Rascunho"');
    expect(await reloadPost(post)).toMatchObject({
      currentVersion: 1,
      campaignId: c2.id,
      caption: 'Peça para aprovação #cafe',
    });

    // O gestor segue com o token que a resposta devolveu (o fim da transação).
    const next = await savePostDraft(
      s.ctx.gestor,
      composerForm(tabGestor, {
        campaign: c2.ulid,
        caption: 'Legenda do gestor',
        expectedLockVersion: String(saved.post.lockVersion),
      }),
      { mode: 'autosave' },
    );
    expect(next.post).toMatchObject({ currentVersion: 2, campaignId: c2.id });
    expect(next.post.lockVersion).toBe((await reloadPost(post)).lockVersion);
  });

  it('B-07: a aprovação com publicação automática agenda o post sem data; o composer aberto antes recebe 409 (criadora e gestor), sem apagar a data nem devolver o post ao cliente', async () => {
    const s = await approvalScenario({ client: { settings: { autoPublishOnApproval: true } } });
    const c2 = await createCampaign({ clientId: s.client.id, name: 'Campanha nova' });
    const post = await readyPost(s.client.id, s.account.id, { scheduledAt: null });
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const tabCriador = await open(s.ctx.criador, post.ulid);
    const tabGestor = await open(s.ctx.gestor, post.ulid);
    expect(tabCriador.initial.scheduledAt).toBe('');
    expect(tabCriador.post).toMatchObject({ version: 1, status: PostStatus.AwaitingClient });

    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: post.ulid, decision: 'approved' },
      T1,
    );
    const approved = await reloadPost(post);
    expect(approved).toMatchObject({
      status: PostStatus.Scheduled,
      currentVersion: 1,
      approvedVersion: 1,
      scheduledAt: new Date('2026-03-10T16:07:00.000Z'),
    });

    // A criadora corrige a legenda com a data vazia que a tela recebeu: 409, não o erro de
    // permissão num campo que ela não mexeu.
    const forCriador = await conflict(
      savePostDraft(s.ctx.criador, composerForm(tabCriador, { caption: 'Vírgula corrigida' }), {
        mode: 'autosave',
      }),
    );
    expect(forCriador.message).toContain('com a situação "Agendado"');
    // O gestor troca só a campanha: 409, e o post continua agendado, com a data e o link.
    await conflict(
      savePostDraft(s.ctx.gestor, composerForm(tabGestor, { campaign: c2.ulid }), {
        mode: 'autosave',
      }),
    );
    await conflict(
      savePostDraft(s.ctx.gestor, composerForm(tabGestor, { caption: 'Vírgula corrigida' }), {
        mode: 'save',
      }),
    );
    expect(await reloadPost(post)).toMatchObject({
      status: PostStatus.Scheduled,
      currentVersion: 1,
      approvedVersion: 1,
      campaignId: null,
      caption: 'Peça para aprovação #cafe',
      scheduledAt: new Date('2026-03-10T16:07:00.000Z'),
    });
    const links = await linksOf(post);
    expect(links.every((link) => link.revokedAt === null)).toBe(true);
  });

  it('B-08: o envio feito em outra aba invalida o composer aberto: 409, sem versão nova, e o link que acabou de sair continua valendo', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const tab = await open(s.ctx.gestor, post.ulid);
    expect(tab.post).toMatchObject({ version: 1, status: PostStatus.Draft });

    const sent = await submitPostForApproval(
      s.ctx.gestor,
      { postUlid: post.ulid, expectedVersion: '1', expectedStatus: PostStatus.Draft },
      T0,
    );
    const token = tokenOf(sent.links[0]?.url ?? '');

    const error = await conflict(
      savePostDraft(s.ctx.gestor, composerForm(tab, { caption: 'Vírgula corrigida' }), {
        mode: 'autosave',
      }),
    );
    expect(error.message).toContain('com a situação "Aguardando cliente"');
    expect(await reloadPost(post)).toMatchObject({
      status: PostStatus.AwaitingClient,
      currentVersion: 1,
      caption: 'Peça para aprovação #cafe',
    });
    const view = await openMagicLinkPost(token, { ip: nextIp(), now: T0 });
    expect(view.kind).toBe('post');
  });

  it('B-08: o reenvio da mesma versão (nenhuma coluna muda) também invalida o composer aberto antes dele', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const tab = await open(s.ctx.gestor, post.ulid);
    expect(tab.post).toMatchObject({ version: 1, status: PostStatus.AwaitingClient });

    const resent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T1);
    expect(resent.approvalCreated).toBe(false);
    await conflict(
      savePostDraft(s.ctx.gestor, composerForm(tab, { caption: 'Vírgula corrigida' }), {
        mode: 'autosave',
      }),
    );
    expect((await reloadPost(post)).currentVersion).toBe(1);
    const view = await openMagicLinkPost(tokenOf(resent.links[0]?.url ?? ''), {
      ip: nextIp(),
      now: T1,
    });
    expect(view.kind).toBe('post');
  });

  it('o reagendamento pelo calendário (mesmo caminho do arrastar) invalida o composer aberto', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const tab = await open(s.ctx.gestor, post.ulid);
    await reschedulePost(s.ctx.gestor, post.ulid, new Date('2031-05-20T12:00:00.000Z'));
    await conflict(
      savePostDraft(s.ctx.gestor, composerForm(tab, { caption: 'Outra legenda' }), {
        mode: 'autosave',
      }),
    );
    expect((await reloadPost(post)).scheduledAt).toEqual(new Date('2031-05-20T12:00:00.000Z'));
  });

  it('o "Enviar para aprovação" do composer confere o token uma vez: com o token da tela envia; com o token antigo, 409 sem gravar', async () => {
    const s = await approvalScenario();
    const c2 = await createCampaign({ clientId: s.client.id });
    const post = await readyPost(s.client.id, s.account.id);
    const tab = await open(s.ctx.gestor, post.ulid);
    const other = await open(s.ctx.gestor, post.ulid);
    await savePostDraft(s.ctx.gestor, composerForm(other, { campaign: c2.ulid }), {
      mode: 'autosave',
    });
    await conflict(
      saveAndSubmitForApproval(
        s.ctx.gestor,
        { ...composerForm(tab, { caption: 'Legenda nova' }), expectedStatus: PostStatus.Draft },
        T0,
      ),
    );
    expect(await reloadPost(post)).toMatchObject({ status: PostStatus.Draft, currentVersion: 1 });
    expect(await linksOf(post)).toHaveLength(0);

    const fresh = await open(s.ctx.gestor, post.ulid);
    const sent = await saveAndSubmitForApproval(
      s.ctx.gestor,
      { ...composerForm(fresh, { caption: 'Legenda nova' }), expectedStatus: PostStatus.Draft },
      T0,
    );
    expect(sent.post).toMatchObject({ status: PostStatus.AwaitingClient, currentVersion: 2 });
  });

  it('pela Server Action: o formulário leva o token, a resposta devolve o do fim da transação e o salvamento seguinte passa com ele', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const tab = await open(s.ctx.gestor, post.ulid);
    resetFakeRequest();
    const { token } = await createSession(s.gestor.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });

    const toFormData = (input: PostComposerInput) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(input)) {
        for (const item of Array.isArray(value) ? value : [value ?? '']) {
          data.append(key, String(item));
        }
      }
      return data;
    };

    const first = await autosaveAction(toFormData(composerForm(tab, { caption: 'Primeira' })), T0);
    expect(first.ok).toBe(true);
    const firstPost = first.ok ? first.data?.post : undefined;
    expect(firstPost?.lockVersion).toBe((await reloadPost(post)).lockVersion);
    expect(firstPost?.lockVersion).not.toBe(tab.post?.lockVersion);

    const second = await autosaveAction(
      toFormData(
        composerForm(tab, {
          caption: 'Segunda',
          expectedVersion: String(firstPost?.version),
          expectedLockVersion: String(firstPost?.lockVersion),
        }),
      ),
      T0,
    );
    expect(second).toMatchObject({ ok: true });

    // O valor antigo (o da tela antes do primeiro salvamento) recebe 409.
    const stale = toFormData(composerForm(tab, { caption: 'Terceira' }));
    expect(stale.get(POST_FORM_FIELDS.expectedLockVersion)).toBe(String(tab.post?.lockVersion));
    const refused = await autosaveAction(stale, T0);
    expect(refused).toMatchObject({ ok: false, status: 409 });
    expect((await reloadPost(post)).caption).toBe('Segunda');
    // Nada do token chega a ser gravado a partir do formulário.
    const [row] = await getDb()
      .select({ lockVersion: posts.lockVersion })
      .from(posts)
      .where(eq(posts.id, post.id));
    expect(row?.lockVersion).toBe((await reloadPost(post)).lockVersion);
    expect(await getDb().select().from(approvalLinks)).toHaveLength(0);
  });
});

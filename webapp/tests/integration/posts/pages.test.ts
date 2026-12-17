import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { autosalvarPost, salvarRascunho } from '@/app/_actions/posts';
import { GET as pickerRoute } from '@/app/api/midia/selecao/route';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import EditPostPage from '@/app/painel/posts/[ulid]/editar/page';
import PostPage from '@/app/painel/posts/[ulid]/page';
import NewPostPage from '@/app/painel/posts/novo/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { posts, postVersions } from '@/server/db/schema';
import { getNewPostPage, getPostDetail } from '@/server/modules/posts/queries';
import {
  AccountType,
  ClientStatus,
  ConnectionStatus,
  PostStatus,
  PostType,
  RoleName,
} from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createCampaign,
  createClient,
  createComment,
  createHashtagSet,
  createMediaAsset,
  createPost,
  createPostMetric,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * As telas de post renderizadas no servidor com o usuário do cookie (o
 * `Phase2PagesTest` e os `assertSee` do Laravel), as Server Actions do
 * composer e a biblioteca em modo seleção.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

type Element = Parameters<typeof renderToStaticMarkup>[0];

/** HTML sem os marcadores `` que o React põe entre trechos de texto. */
function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

async function newPage(query: Record<string, string> = {}): Promise<string> {
  return markup(await NewPostPage({ searchParams: Promise.resolve(query) }));
}

async function editPage(ulid: string, query: Record<string, string> = {}): Promise<string> {
  return markup(
    await EditPostPage({ params: Promise.resolve({ ulid }), searchParams: Promise.resolve(query) }),
  );
}

async function postPage(ulid: string, query: Record<string, string> = {}): Promise<string> {
  return markup(
    await PostPage({ params: Promise.resolve({ ulid }), searchParams: Promise.resolve(query) }),
  );
}

async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

function composerForm(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      data.append(key, item);
    }
  }
  return data;
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

describe('Novo post (/painel/posts/novo, POSTS-167, TELAS-055, TELAS-156 a TELAS-161)', () => {
  it('composer completo: campos, contadores, bloqueios, preview e o envio indisponível com bloqueios (POSTS-283, TELAS-257)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    await createSocialAccount({ clientId: acme.id, username: 'acmecafe' });
    await createSocialAccount({
      clientId: acme.id,
      username: 'acme_criadora',
      accountType: AccountType.Creator,
    });
    await createCampaign({ clientId: acme.id, name: 'Antiga', startsAt: new Date('2026-01-01') });
    await createCampaign({ clientId: acme.id, name: 'Nova', startsAt: new Date('2026-06-01') });
    await createCampaign({ clientId: acme.id, name: 'Sem data', startsAt: null });
    await createHashtagSet({ clientId: acme.id, name: 'Café' });
    await signIn(gestor.id);

    const html = await newPage();
    expect(html).toContain('Novo post');
    expect(html).toContain('Como vai aparecer');
    // Seletor com rótulo visível e a nota (só com mais de um cliente).
    expect(html).toContain('<label for="post-client" class="label">Cliente</label>');
    expect(html).toContain(
      'Trocar o cliente recomeça o rascunho: mídia e contas pertencem a um cliente só.',
    );
    // Troca pelo botão sempre visível (não ao mudar a lista: a seta do teclado já mudaria
    // de página, WCAG 3.2.2), com ou sem JavaScript.
    expect(html).toMatch(
      /<button type="submit"[^>]*aria-describedby="post-client-note"[^>]*>Trocar<\/button>/,
    );
    expect(html).not.toContain('<noscript><button');
    // Formulário GET de verdade (`?cliente=<ulid>`): sem JavaScript, o botão também troca.
    expect(html).toMatch(/<form[^>]*method="get"[^>]*>(?:(?!<\/form>)[\s\S])*name="cliente"/);
    for (const type of PostType.values) {
      expect(html).toContain(`>${PostType.label(type)}</option>`);
    }
    expect(html).toContain('>A definir</option>');
    expect(html).toContain('@acme_criadora · Creator');
    expect(html).toContain('@acmecafe · Business');
    // Campanhas por início decrescente, as sem data por último; conjuntos de hashtags.
    expect(html.indexOf('>Nova</option>')).toBeLessThan(html.indexOf('>Antiga</option>'));
    expect(html.indexOf('>Antiga</option>')).toBeLessThan(html.indexOf('>Sem data</option>'));
    expect(html).toContain('>Sem campanha</option>');
    expect(html).toContain('+ Café');
    expect(html).toContain('Publicar também em');
    expect(html).toContain(
      'Cada conta recebe um post independente, com seu próprio ciclo de aprovação.',
    );
    expect(html).toContain('placeholder="Escreva a legenda. Hashtags contam; emojis também."');
    expect(html).toContain(
      'placeholder="Publicado logo após o post — bom lugar para o bloco de hashtags."',
    );
    expect(html).toContain('maxLength="5000"');
    expect(html).toContain('maxLength="2200"');
    expect(html).toContain('0/2200 caracteres');
    expect(html).toContain('Escolher da biblioteca');
    expect(html).toContain('Resolva antes de enviar para aprovação');
    expect(html).toContain(
      'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
    );
    expect(html).toContain('Salvar rascunho');
    // Com bloqueios, o envio fica indisponível (focável) e aponta para a explicação (POSTS-075).
    expect(html).toMatch(
      /<button type="submit"[^>]*aria-describedby="post-send-note"[^>]*aria-disabled="true"[^>]*>Enviar para aprovação<\/button>/,
    );
    expect(html).toContain(
      'O envio para aprovação fica liberado quando a lista &quot;Resolva antes de enviar para aprovação&quot; estiver vazia.',
    );
    expect(html).toContain('name="expectedStatus" value=""');
    expect(html).toContain('type="datetime-local"');
    // Sem métricas: "indisponível", nunca um horário inventado.
    expect(html).toContain('Melhores horários: indisponível');
    // Preview: o usuário da primeira conta conectada, sem "@".
    expect(html).toContain('acme_criadora');
  });

  it('sem nenhum cliente: volta para Clientes com o erro (POSTS-142)', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    await expectRedirect(newPage(), '/painel/clientes?erro=sem-cliente-posts');
  });

  it('?cliente= de cliente alheio → 403; malformado ou inexistente → 404; pausado e encerrado aparecem (POSTS-164, POSTS-322)', async () => {
    const own = await createClient({ name: 'beta', status: ClientStatus.Paused });
    const closed = await createClient({ name: 'Álvaro', status: ClientStatus.Churned });
    const first = await createClient({ name: 'alfa' });
    const foreign = await createClient({ name: 'Outro' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [own, closed, first] });
    await signIn(gestor.id);
    const html = await newPage();
    // Primeiro por nome sem diferenciar maiúsculas nem acentos (POSTS-348).
    expect(html).toMatch(new RegExp(`name="clientUlid" value="${first.ulid}"`));
    expect(html.indexOf('>alfa</option>')).toBeLessThan(html.indexOf('>Álvaro</option>'));
    expect(html.indexOf('>Álvaro</option>')).toBeLessThan(html.indexOf('>beta</option>'));
    expect(await httpError(newPage({ cliente: foreign.ulid }))).toBe(403);
    expect(await httpError(newPage({ cliente: 'abc' }))).toBe(404);
    expect(await httpError(newPage({ cliente: '01J0000000000000000000000Z' }))).toBe(404);
  });

  it('criador: data só leitura e sem envio para aprovação (POSTS-226, POSTS-225)', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await signIn(criador.id);
    const html = await newPage();
    expect(html).toMatch(/type="datetime-local"[^>]*readOnly=""/);
    expect(html).toContain('Seu papel não define a data de publicação: um gestor agenda o post.');
    expect(html).toContain('Seu papel não envia posts para aprovação');
    // Sem conta do Instagram: o próximo passo real. O criador não conecta: diz a quem pedir.
    expect(html).toContain(
      'Este cliente ainda não tem conta do Instagram conectada. Salve o rascunho agora e peça a quem gerencia as integrações da agência para conectar uma na página do cliente antes de agendar.',
    );
    expect(html).not.toContain('próxima fase');
    expect(html).not.toContain('sistema atual');

    // Quem conecta (gestor) recebe o link para a página do cliente.
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const asGestor = await newPage();
    expect(asGestor).toContain(
      `Este cliente ainda não tem conta do Instagram conectada. Salve o rascunho agora e conecte uma na <a href="/painel/clientes/${client.ulid}"`,
    );
    expect(asGestor).toContain('>página do cliente</a> antes de agendar.');
    expect(asGestor).not.toContain('peça a quem gerencia as integrações');
  });

  it('usuário do cliente vai para o portal; aprovador não cria post (POSTS-147)', async () => {
    const client = await createClient();
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(approver.id);
    await expectRedirect(newPage(), '/portal');
  });

  it('melhores horários só com conta escolhida e só das contas do cliente: sem conta conectada, nenhuma sugestão; a conta de outro cliente fica de fora (METRICAS-050)', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const other = await createClient({ name: 'Outro' });
    const revoked = await createSocialAccount({
      clientId: client.id,
      connectionStatus: ConnectionStatus.Revoked,
    });
    const foreign = await createSocialAccount({ clientId: other.id });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client, other] });
    await signIn(gestor.id);

    // Post novo sem conta conectada: o seletor começa vazio e nada é sugerido.
    const html = await newPage({ cliente: client.ulid });
    expect(html).not.toContain('Melhores horários');
    const page = await getNewPostPage(await contextFor(gestor), { cliente: client.ulid });
    if (page.kind !== 'composer') throw new Error('esperava o composer');
    expect(page.data.initial.socialAccount).toBe('');
    // As sugestões vêm só das contas deste cliente (nunca de outro).
    expect(Object.keys(page.data.bestHours)).toEqual([revoked.ulid]);
    expect(page.data.bestHours).not.toHaveProperty(foreign.ulid);

    // Post salvo sem conta: também nada.
    const post = await createPost({ clientId: client.id, socialAccountId: null });
    expect(await editPage(post.ulid)).not.toContain('Melhores horários');
  });

  it('melhores horários com 30+ posts medidos, no fuso do cliente (POSTS-299, POSTS-177)', async () => {
    const client = await createClient({ timezone: 'America/Sao_Paulo' });
    const account = await createSocialAccount({ clientId: client.id });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const publish = async (iso: string, rate: number) => {
      const post = await createPost({
        clientId: client.id,
        socialAccountId: account.id,
        state: 'published',
        publishedAt: new Date(iso),
      });
      // Métrica antiga sem engajamento: vale a mais recente.
      await createPostMetric(post, {
        collectedAt: new Date('2026-01-01T00:00:00Z'),
        engagementRate: null,
      });
      await createPostMetric(post, {
        collectedAt: new Date('2026-02-01T00:00:00Z'),
        engagementRate: rate,
      });
    };
    for (let i = 0; i < 29; i++) {
      await publish('2026-01-10T21:00:00Z', 8);
    }
    await signIn(gestor.id);
    expect(await newPage()).toContain(
      'Melhores horários: indisponível. A conta tem 29 posts publicados com métricas; a sugestão aparece a partir de 30 (faltam 1).',
    );
    await publish('2026-01-11T12:00:00Z', 1);
    await publish('2026-01-12T12:00:00Z', 1);
    expect(await newPage()).toContain(
      'Melhores horários desta conta pelo histórico: 18h (8,0% de engajamento), 09h (1,0% de engajamento).',
    );
  });
});

describe('Editar post (/painel/posts/<ulid>/editar, POSTS-143, POSTS-149, POSTS-168)', () => {
  it('carrega o post, com situação, versão, mídia e o aviso de post aprovado', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
    const post = await createPost({
      clientId: client.id,
      state: 'approved',
      caption: 'Legenda gravada',
      socialAccountId: account.id,
      scheduledAt: new Date('2031-03-15T21:00:00Z'),
      currentVersion: 1,
    });
    const asset = await createMediaAsset({ clientId: client.id, localThumbPath: 't.webp' });
    await attachMediaToPost(post, asset);
    await signIn(gestor.id);
    const html = await editPage(post.ulid, { aviso: 'rascunho-salvo' });
    expect(html).toContain('Editar post');
    expect(html).toContain('Acme Café');
    expect(html).toContain('Rascunho salvo.');
    expect(html).toContain('Legenda gravada');
    expect(html).toContain('value="2031-03-15T18:00"');
    expect(html).toContain('15/03/2031 18:00 (horário de Brasília) — 15/03/2031 21:00 UTC');
    expect(html).toContain(`src="/api/midia/${asset.ulid}/miniatura"`);
    expect(html).toContain(`Remover ${asset.filename}`);
    expect(html).toContain(`Mover ${asset.filename} para a esquerda`);
    expect(html).toContain('>Aprovado</span>');
    expect(html).toContain('versão 1');
    expect(html).toContain(
      'Este post já foi aprovado. Qualquer alteração cria uma versão nova, devolve o post para o cliente e invalida os links de aprovação já enviados.',
    );
    expect(html).not.toContain('Publicar também em');
  });

  it('criador abrindo post de outro cliente → 403; post publicado (não se edita) → 403; excluído → 404 (POSTS-285, POSTS-242)', async () => {
    const own = await createClient();
    const other = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [own] });
    await signIn(criador.id);
    const foreign = await createPost({ clientId: other.id });
    expect(await httpError(editPage(foreign.ulid))).toBe(403);
    const published = await createPost({ clientId: own.id, state: 'published' });
    expect(await httpError(editPage(published.ulid))).toBe(403);
    const deleted = await createPost({ clientId: own.id, deletedAt: new Date() });
    expect(await httpError(editPage(deleted.ulid))).toBe(404);
    expect(await httpError(editPage('nao-e-ulid'))).toBe(404);
  });

  it('mídia excluída da biblioteca sai da seleção com o aviso (POSTS-245)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id, type: PostType.Carousel });
    await attachMediaToPost(post, await createMediaAsset({ clientId: client.id }));
    await attachMediaToPost(
      post,
      await createMediaAsset({ clientId: client.id, deletedAt: new Date() }),
    );
    await signIn(gestor.id);
    const html = await editPage(post.ulid);
    expect(html).toContain('Uma mídia deste post foi excluída da biblioteca e saiu da seleção.');
    expect(html).toContain('1/10');
  });
});

describe('Página do post (/painel/posts/<ulid>, POSTS-184 a POSTS-186)', () => {
  it('selos, versão, legenda, primeiro comentário, tipo, conta, agendamento local e UTC, contadores e a conversa', async () => {
    const client = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client], name: 'Gabriel' });
    const account = await createSocialAccount({ clientId: client.id, username: 'acmecafe' });
    const post = await createPost({
      clientId: client.id,
      state: 'awaitingClient',
      caption: 'Linha 1\nLinha 2 #um @dois',
      firstComment: '#bloco #de #hashtags',
      socialAccountId: account.id,
      scheduledAt: new Date('2026-03-15T21:00:00Z'),
      currentVersion: 3,
      createdBy: gestor.id,
    });
    await createComment({
      post,
      internal: true,
      userId: gestor.id,
      body: 'Revisar a cor',
      postVersion: 2,
    });
    await createComment({ post, guestName: null, body: 'Pode publicar' });
    await signIn(gestor.id);
    const html = await postPage(post.ulid);
    expect(html).toContain('>Post</h1>');
    expect(html).toContain('>Aguardando cliente</span>');
    expect(html).toContain('>Aguardando decisão</span>');
    expect(html).toContain('versão 3');
    expect(html).toContain('Linha 1\nLinha 2 #um @dois');
    expect(html).toContain('Primeiro comentário');
    expect(html).toContain('#bloco #de #hashtags');
    expect(html).toContain('Imagem no feed');
    expect(html).toContain('@acmecafe');
    expect(html).toContain('15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC');
    expect(html).toContain('25/2200 caracteres');
    expect(html).toContain('1/30 hashtags');
    expect(html).toContain('1/50 menções');
    // Conversa: o interno aparece para a agência, com o selo e a versão; convidado sem nome.
    expect(html).toContain('Revisar a cor');
    expect(html).toContain('>interno</span>');
    expect(html).toContain(' · versão 2');
    expect(html).toContain('Convidado');
    expect(html).toContain('Editar post');
  });

  it('a conversa preserva as quebras de linha do comentário, como a legenda (TELAS-383)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id, createdBy: gestor.id });
    await createComment({ post, userId: gestor.id, body: 'Primeira linha\nSegunda linha' });
    await signIn(gestor.id);
    const html = await postPage(post.ulid);
    // No Laravel, a página do post juntava tudo numa linha (sem whitespace-pre-line).
    expect(html).toMatch(
      /<p class="mt-1 whitespace-pre-line[^"]*">Primeira linha\nSegunda linha<\/p>/,
    );
  });

  it('sem legenda, sem conta e sem data; conversa vazia; versões gravadas pelo composer', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const post = await createPost({
      clientId: client.id,
      caption: null,
      scheduledAt: null,
      state: 'published',
    });
    await signIn(owner.id);
    const html = await postPage(post.ulid);
    expect(html).toContain('Sem legenda.');
    expect(html).toContain('Nenhum comentário');
    expect(html).toContain(
      'Comentários internos e do cliente aparecem aqui, presos à versão do post.',
    );
    expect(html).toMatch(/Agendamento<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toMatch(/Conta<\/dt><dd[^>]*>—<\/dd>/);
    // Publicado não se edita: sem o botão.
    expect(html).not.toContain('Editar post');
    expect(html).toContain('Nenhuma versão registrada');
  });

  it('histórico de versões: as 20 mais recentes, com "Mostrando as 20 versões mais recentes de N." quando há mais (B-05)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id, currentVersion: 25 });
    const base = Date.UTC(2026, 2, 10, 15, 0, 0);
    await getDb()
      .insert(postVersions)
      .values(
        Array.from({ length: 25 }, (_, index) => ({
          postId: post.id,
          version: index + 1,
          snapshot: { caption: `v${index + 1}` },
          changeSummary: `Mudança ${index + 1}`,
          createdBy: gestor.id,
          createdAt: new Date(base + index * 20_000),
        })),
      );
    const short = await createPost({ clientId: client.id, currentVersion: 3 });
    await getDb()
      .insert(postVersions)
      .values(
        [1, 2, 3].map((version) => ({
          postId: short.id,
          version,
          snapshot: {},
          changeSummary: `Curta ${version}`,
          createdAt: new Date(base),
        })),
      );
    const ctx = await contextFor(gestor);

    const detail = await getPostDetail(ctx, post.ulid);
    expect(detail.versions.map((row) => row.version)).toEqual(
      Array.from({ length: 20 }, (_, index) => 25 - index),
    );
    expect(detail.versionsTotal).toBe(25);
    const shortDetail = await getPostDetail(ctx, short.ulid);
    expect(shortDetail.versions.map((row) => row.version)).toEqual([3, 2, 1]);
    expect(shortDetail.versionsTotal).toBe(3);

    await signIn(gestor.id);
    const html = await postPage(post.ulid);
    expect(html).toContain('Mostrando as 20 versões mais recentes de 25.');
    expect(html).toContain('versão 6');
    expect(html).not.toContain('versão 5<');
    expect(await postPage(short.ulid)).not.toContain('Mostrando as');
  });

  it('post de outro cliente → 403; inexistente → 404 (POSTS-148, POSTS-351)', async () => {
    const own = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [own] });
    await signIn(gestor.id);
    const foreign = await createPost({ clientId: other.id });
    expect(await httpError(postPage(foreign.ulid))).toBe(403);
    expect(await httpError(postPage('01J0000000000000000000000Z'))).toBe(404);
  });
});

describe('Últimos posts na página do cliente (CLIENTES-022, CLIENTES-145, CLIENTES-188)', () => {
  it('10 por data decrescente, sem data por último, legenda cortada em 70 e "Novo post"', async () => {
    const client = await createClient({ timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await createPost({ clientId: client.id, caption: 'Sem data', scheduledAt: null });
    for (let day = 1; day <= 10; day++) {
      await createPost({
        clientId: client.id,
        caption: `Post do dia ${day}`,
        scheduledAt: new Date(`2026-04-${String(day).padStart(2, '0')}T21:00:00Z`),
      });
    }
    const latest = await createPost({
      clientId: client.id,
      caption: `${'a'.repeat(80)}`,
      scheduledAt: new Date('2026-05-01T12:00:00Z'),
      status: PostStatus.Scheduled,
    });
    await signIn(gestor.id);
    const html = markup(
      await ClientPage({
        params: Promise.resolve({ ulid: client.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain('Últimos posts');
    expect(html).toContain(`href="/painel/posts/novo?cliente=${client.ulid}"`);
    expect(html).toContain(`${'a'.repeat(70)}...`);
    expect(html).toContain('Imagem no feed · 01/05/2026 09:00');
    // Cada linha leva ao post e mostra o selo do status (TELAS-123).
    expect(html).toContain(`href="/painel/posts/${latest.ulid}"`);
    expect(html).toContain('>Agendado</span>');
    expect(html).toContain('Post do dia 2');
    // 10 itens: o mais antigo (dia 1) e o sem data ficaram de fora.
    expect(html).not.toContain('Post do dia 1<');
    expect(html).not.toContain('>Sem data<');
    expect(html.indexOf(`${'a'.repeat(70)}...`)).toBeLessThan(html.indexOf('Post do dia 10'));
  });

  it('sem posts: o estado vazio diz o próximo passo', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const html = markup(
      await ClientPage({
        params: Promise.resolve({ ulid: client.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(html).toContain('Nenhum post ainda');
    expect(html).toContain(
      'Crie o primeiro post em &quot;Novo post&quot;. Ele aparece aqui assim que for salvo.',
    );
  });
});

describe('Server Actions do composer (POSTS-073, POSTS-074, POSTS-135, POSTS-136)', () => {
  it('"Salvar rascunho" do post novo leva à edição com o aviso; do post em edição, fica na tela com "Rascunho salvo."', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    let created = '';
    try {
      await salvarRascunho(
        null,
        composerForm({ clientUlid: client.ulid, type: 'feed_image', caption: 'Oi' }),
      );
    } catch (error) {
      created = String((error as { digest?: string }).digest);
    }
    const [post] = await getDb().select().from(posts);
    expect(created).toContain(`/painel/posts/${post?.ulid}/editar?aviso=rascunho-salvo`);
    const again = await salvarRascunho(
      null,
      composerForm({
        postUlid: post?.ulid ?? '',
        expectedVersion: '1',
        type: 'feed_image',
        caption: 'Oi de novo',
      }),
    );
    expect(again).toMatchObject({ ok: true, message: 'Rascunho salvo.' });
    expect(again.ok && again.data?.post.version).toBe(2);
  });

  it('salvamento automático devolve a situação e a hora no fuso do cliente; erro de domínio vira mensagem', async () => {
    const client = await createClient({ timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const result = await autosalvarPost(
      composerForm({ clientUlid: client.ulid, type: 'carousel', caption: 'Rascunho\u0000' }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok || !result.data) throw new Error('falhou');
    expect(result.data.savedAtLabel).toMatch(/^\d{2}:\d{2}:\d{2}$/);
    expect(result.data.post).toMatchObject({
      status: 'draft',
      statusLabel: 'Rascunho',
      version: 1,
    });
    const [row] = await getDb().select().from(posts).where(eq(posts.ulid, result.data.post.ulid));
    expect(row?.caption).toBe('Rascunho');

    const conflict = await autosalvarPost(
      composerForm({ postUlid: result.data.post.ulid, expectedVersion: '7', type: 'carousel' }),
    );
    expect(conflict).toMatchObject({ ok: false, status: 409 });
    const tooLong = await autosalvarPost(
      composerForm({ clientUlid: client.ulid, type: 'feed_image', caption: 'a'.repeat(5001) }),
    );
    expect(tooLong.ok).toBe(false);
    expect(!tooLong.ok && tooLong.errors.caption).toEqual([
      'A legenda pode ter no máximo 5.000 caracteres. Resuma o texto e tente de novo.',
    ]);
  });
});

describe('biblioteca em modo seleção (GET /api/midia/selecao, MIDIA-033, MIDIA-038)', () => {
  async function pick(query: Record<string, string>) {
    const response = await pickerRoute(
      new Request(`http://localhost:3000/api/midia/selecao?${new URLSearchParams(query)}`),
    );
    return { status: response.status, body: await response.json() };
  }

  it('lista as mídias do cliente com busca, tipo e ids; outro cliente 403; sem sessão 401', async () => {
    const client = await createClient();
    const other = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const photo = await createMediaAsset({ clientId: client.id, filename: 'Verão na praia.jpg' });
    const video = await createMediaAsset({ clientId: client.id, kind: 'video' });
    await createMediaAsset({ clientId: client.id, deletedAt: new Date() });
    await createMediaAsset({ clientId: other.id });

    resetFakeRequest();
    expect((await pick({ cliente: client.ulid })).status).toBe(401);

    await signIn(gestor.id);
    const all = await pick({ cliente: client.ulid });
    expect(all.status).toBe(200);
    expect(all.body.data.items.map((item: { ulid: string }) => item.ulid).sort()).toEqual(
      [photo.ulid, video.ulid].sort(),
    );
    expect(all.body.data.items[0]).not.toHaveProperty('id');
    const search = await pick({ cliente: client.ulid, busca: 'verao' });
    expect(search.body.data.items).toHaveLength(1);
    const videos = await pick({ cliente: client.ulid, tipo: 'video' });
    expect(videos.body.data.items.map((item: { ulid: string }) => item.ulid)).toEqual([video.ulid]);
    const ids = await pick({ cliente: client.ulid, ids: `${video.ulid},${photo.ulid}` });
    expect(ids.body.data.items.map((item: { ulid: string }) => item.ulid)).toEqual([
      video.ulid,
      photo.ulid,
    ]);
    expect((await pick({ cliente: other.ulid })).status).toBe(403);
    expect((await pick({ cliente: 'abc' })).status).toBe(404);
  });
});

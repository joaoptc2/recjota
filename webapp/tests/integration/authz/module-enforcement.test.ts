import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import type { RequestContext } from '@/server/authz/context';
import { moduleGrantedSql, peopleWhoCan } from '@/server/authz/modules';
import {
  approvalPolicy,
  briefPolicy,
  clientPolicy as clientPolicyForTest,
  financeEntryPolicy,
  galleryPolicy,
  mediaAssetPolicy,
  postPolicy,
  reportPolicy,
  socialAccountPolicy,
  taskPolicy,
} from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { posts, users } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { approveAllPending } from '@/server/modules/approvals/actions/decide';
import { getApprovalQueue } from '@/server/modules/approvals/queue';
import { getBriefsPage } from '@/server/modules/briefs/queries';
import { createCampaign as createCampaignAction } from '@/server/modules/campaigns/actions/save-campaign';
import { getCampaignsPage, getEditCampaignPage } from '@/server/modules/campaigns/queries';
import { createClient as createClientAction } from '@/server/modules/clients/actions/create-client';
import { getClientDetail, listClientOptions, listClients } from '@/server/modules/clients/queries';
import { createLead as createLeadAction } from '@/server/modules/commercial/actions/leads';
import { leadDetail, listLeads } from '@/server/modules/commercial/queries/leads';
import { getAgencyDashboard } from '@/server/modules/dashboard/queries';
import { getFinanceSummary } from '@/server/modules/finance/queries';
import { createGallery as createGalleryAction } from '@/server/modules/galleries/actions/create';
import { getGalleryAdmin, listGalleries } from '@/server/modules/galleries/queries';
import { precheckClientExport, startClientExport } from '@/server/modules/lgpd/export';
import { canUploadToClient } from '@/server/modules/media/access';
import { createMediaFolder } from '@/server/modules/media/actions/folders';
import { resolveUploadTarget } from '@/server/modules/media/actions/upload-media';
import { resolveMediaFile } from '@/server/modules/media/delivery';
import { getMediaLibrary } from '@/server/modules/media/queries';
import { getPortalHome } from '@/server/modules/portal/queries';
import { getPostDetail } from '@/server/modules/posts/queries';
import { saveAgencyBranding } from '@/server/modules/settings/actions/save-agency-branding';
import { getAgencyBrandingForm } from '@/server/modules/settings/queries';
import { createTask as createTaskAction } from '@/server/modules/tasks/actions/create-task';
import { getTaskBoard } from '@/server/modules/tasks/queries';
import { listAgencyUsers } from '@/server/modules/users/queries';
import {
  AppModule,
  ApprovalRole,
  FinanceDirection,
  Permission,
  PostStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import { moduleCeiling } from '@/shared/rules/modules';
import { contextFor } from '../../helpers/auth';
import { createLead } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  type ClientRow,
  createApproval,
  createCampaign,
  createClient,
  createGallery,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
  type UserRow,
} from '../../helpers/factories';
import { createFinanceEntry } from '../../helpers/finance';
import { captureLogger } from '../../helpers/log-capture';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { readZip } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-modulos-');

/**
 * Módulos na prática (ESPEC-FASE-5, trilha P1, B.6): sem o módulo, a lista, o detalhe por ULID e a
 * Server Action (o caso de uso) respondem 403 pela policy; com o módulo, o mesmo caminho passa. Os
 * casos de borda da revisão adversarial vêm depois da tabela.
 */

async function expectForbidden(run: () => unknown): Promise<void> {
  let caught: unknown = null;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught, 'esperava 403 (ForbiddenError)').toBeInstanceOf(ForbiddenError);
  expect((caught as ForbiddenError).status).toBe(403);
}

async function expectNotForbidden(run: () => unknown): Promise<void> {
  try {
    await run();
  } catch (error) {
    // Validação (422) ou 404 dizem que a autorização passou; só o 403 reprova.
    expect(error).not.toBeInstanceOf(ForbiddenError);
  }
}

/** Admin (teto inteiro, vê todos os clientes) sem um módulo (as dependências caem sozinhas). */
async function adminWithout(module: AppModule): Promise<{ user: UserRow; ctx: RequestContext }> {
  const keep = moduleCeiling(UserType.Agency, RoleName.Admin).filter(
    (key) =>
      key !== module &&
      !(
        module === AppModule.Conteudo &&
        (key === AppModule.Aprovacoes || key === AppModule.Campanhas)
      ),
  );
  const user = await createUser({ role: RoleName.Admin, modules: keep });
  return { user, ctx: await contextFor(user) };
}

interface Fixture {
  client: ClientRow;
  post: Awaited<ReturnType<typeof createPost>>;
  gallery: Awaited<ReturnType<typeof createGallery>>;
  task: Awaited<ReturnType<typeof createTask>>;
  campaign: Awaited<ReturnType<typeof createCampaign>>;
  lead: Awaited<ReturnType<typeof createLead>>;
  entry: Awaited<ReturnType<typeof createFinanceEntry>>;
}

interface ModuleCase {
  module: AppModule;
  list: (ctx: RequestContext, f: Fixture) => unknown;
  detail: (ctx: RequestContext, f: Fixture) => unknown;
  action: (ctx: RequestContext, f: Fixture) => unknown;
}

const CASES: readonly ModuleCase[] = [
  {
    module: AppModule.Clientes,
    list: (ctx) => listClients(ctx),
    detail: (ctx, f) => getClientDetail(ctx, f.client.ulid),
    action: (ctx) => createClientAction(ctx, {}),
  },
  {
    module: AppModule.Conteudo,
    list: (ctx) => assertCan(ctx, postPolicy, 'viewAny'),
    detail: (ctx, f) => getPostDetail(ctx, f.post.ulid),
    action: (ctx, f) => assertCan(ctx, postPolicy, 'update', f.post),
  },
  {
    module: AppModule.Aprovacoes,
    list: (ctx) => getApprovalQueue(ctx, 'agency', {}),
    detail: (ctx, f) => assertCan(ctx, approvalPolicy, 'update', { clientId: f.client.id }),
    action: (ctx) => approveAllPending(ctx),
  },
  {
    module: AppModule.Biblioteca,
    list: (ctx, f) => getMediaLibrary(ctx, { cliente: f.client.ulid }),
    detail: (ctx) => assertCan(ctx, mediaAssetPolicy, 'browse'),
    action: (ctx, f) =>
      createMediaFolder(ctx, { clientUlid: f.client.ulid, parentUlid: null, name: 'Pasta nova' }),
  },
  {
    module: AppModule.Galerias,
    list: (ctx) => listGalleries(ctx),
    detail: (ctx, f) => getGalleryAdmin(ctx, f.gallery.ulid),
    action: (ctx) => createGalleryAction(ctx, {}),
  },
  {
    module: AppModule.Tarefas,
    list: (ctx) => getTaskBoard(ctx, {}),
    detail: (ctx, f) => assertCan(ctx, taskPolicy, 'view', f.task),
    action: (ctx) => createTaskAction(ctx, {}),
  },
  {
    module: AppModule.Campanhas,
    list: (ctx) => getCampaignsPage(ctx, {}),
    detail: (ctx, f) => getEditCampaignPage(ctx, f.campaign.ulid),
    action: (ctx) => createCampaignAction(ctx, {}),
  },
  {
    module: AppModule.Briefings,
    list: (ctx) => getBriefsPage(ctx, {}),
    detail: (ctx) => assertCan(ctx, briefPolicy, 'viewAny'),
    action: (ctx) => assertCan(ctx, briefPolicy, 'create'),
  },
  {
    module: AppModule.Comercial,
    list: (ctx) => listLeads(ctx),
    detail: (ctx, f) => leadDetail(ctx, f.lead.ulid),
    action: (ctx) => createLeadAction(ctx, {}),
  },
  {
    module: AppModule.Financeiro,
    list: (ctx) => getFinanceSummary(ctx),
    detail: (ctx, f) => assertCan(ctx, financeEntryPolicy, 'view', f.entry),
    action: (ctx, f) =>
      assertCan(ctx, financeEntryPolicy, 'create', {
        direction: FinanceDirection.Receivable,
        clientId: f.client.id,
      }),
  },
  {
    module: AppModule.Relatorios,
    list: (ctx) => assertCan(ctx, reportPolicy, 'viewAny'),
    detail: (ctx, f) => assertCan(ctx, reportPolicy, 'view', { clientId: f.client.id }),
    action: (ctx) => assertCan(ctx, reportPolicy, 'create'),
  },
  {
    module: AppModule.Integracoes,
    list: (ctx) => assertCan(ctx, socialAccountPolicy, 'viewAny'),
    detail: (ctx, f) => assertCan(ctx, socialAccountPolicy, 'view', { clientId: f.client.id }),
    action: (ctx) => assertCan(ctx, socialAccountPolicy, 'create'),
  },
  {
    module: AppModule.Configuracoes,
    list: (ctx) => listAgencyUsers(ctx),
    detail: (ctx) => getAgencyBrandingForm(ctx),
    action: (ctx) => saveAgencyBranding(ctx, {}),
  },
];

describe('módulos na prática: sem o módulo, 403 na lista, no detalhe por ULID e na ação', () => {
  let fixture: Fixture;

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
    const client = await createClient({ name: 'Clínica Aurora' });
    const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
    await createApproval({ post });
    fixture = {
      client,
      post,
      gallery: await createGallery({ clientId: client.id, state: 'published' }),
      task: await createTask({ clientId: client.id }),
      campaign: await createCampaign({ clientId: client.id }),
      lead: await createLead(),
      entry: await createFinanceEntry({ clientId: client.id }),
    };
    await createSocialAccount({ clientId: client.id });
  });

  it('a tabela cobre os 13 módulos do catálogo', () => {
    expect(CASES.map((entry) => entry.module).sort()).toEqual([...AppModule.values].sort());
  });

  for (const entry of CASES) {
    it(`${entry.module}: sem o módulo, 403; com o teto inteiro, passa`, async () => {
      const { ctx } = await adminWithout(entry.module);
      await expectForbidden(() => entry.list(ctx, fixture));
      await expectForbidden(() => entry.detail(ctx, fixture));
      await expectForbidden(() => entry.action(ctx, fixture));

      const full = await contextFor(await createUser({ role: RoleName.Admin }));
      await expectNotForbidden(() => entry.list(full, fixture));
      await expectNotForbidden(() => entry.detail(full, fixture));
      await expectNotForbidden(() => entry.action(full, fixture));
    });
  }
});

describe('casos de borda da revisão adversarial', () => {
  let client: ClientRow;

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
    client = await createClient({ name: 'Clínica Aurora' });
  });

  it('o contexto lê módulos e papel na aprovação do banco (vínculo com Revisa não decide, comenta)', async () => {
    const decider = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const reviewer = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client, approvalRole: ApprovalRole.Reviewer }],
      modules: [AppModule.Conteudo, AppModule.Aprovacoes],
    });
    const deciderCtx = await contextFor(decider);
    const reviewerCtx = await contextFor(reviewer);
    expect(deciderCtx.approvalRoles.get(client.id)).toBe(ApprovalRole.Decider);
    expect(reviewerCtx.approvalRoles.get(client.id)).toBe(ApprovalRole.Reviewer);
    expect(reviewerCtx.modules).toEqual(new Set([AppModule.Conteudo, AppModule.Aprovacoes]));

    const post = { clientId: client.id, status: PostStatus.AwaitingClient };
    expect(can(deciderCtx, postPolicy, 'decide', post)).toBe(true);
    expect(can(reviewerCtx, postPolicy, 'decide', post)).toBe(false);
    expect(can(reviewerCtx, postPolicy, 'comment', post)).toBe(true);

    const follower = await createUser({
      role: RoleName.ClientViewer,
      clients: [{ client, approvalRole: ApprovalRole.Follower }],
    });
    const followerCtx = await contextFor(follower);
    expect(can(followerCtx, postPolicy, 'comment', post)).toBe(false);

    const agency = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    expect(agency.approvalRoles.size).toBe(0);
  });

  it('"Aprovar todos": o aprovador só com Fotos recebe 403 e nenhum post muda', async () => {
    const onlyPhotos = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
    await createApproval({ post });

    await expectForbidden(async () => approveAllPending(await contextFor(onlyPhotos)));
    await expectForbidden(async () =>
      approveAllPending(await contextFor(onlyPhotos), { clientUlid: client.ulid }),
    );
    const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
    expect(row?.status).toBe(PostStatus.AwaitingClient);
  });

  it('aprovador só com Aprovações (e Calendário) não decide galeria; só com Fotos decide', async () => {
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const approvalsOnly = await contextFor(
      await createUser({
        role: RoleName.ClientAdmin,
        clients: [client],
        modules: [AppModule.Conteudo, AppModule.Aprovacoes],
      }),
    );
    const photosOnly = await contextFor(
      await createUser({
        role: RoleName.ClientAdmin,
        clients: [client],
        modules: [AppModule.Galerias],
      }),
    );
    expect(can(approvalsOnly, galleryPolicy, 'view', gallery)).toBe(false);
    expect(can(approvalsOnly, galleryPolicy, 'decide', gallery)).toBe(false);
    expect(
      can(approvalsOnly, postPolicy, 'decide', {
        clientId: client.id,
        status: PostStatus.AwaitingClient,
      }),
    ).toBe(true);
    expect(can(photosOnly, galleryPolicy, 'decide', gallery)).toBe(true);
    expect(
      can(photosOnly, postPolicy, 'decide', {
        clientId: client.id,
        status: PostStatus.AwaitingClient,
      }),
    ).toBe(false);
  });

  it('criador com Calendário sem Biblioteca: vê a miniatura do post e não abre a Biblioteca', async () => {
    const creator = await createUser({
      role: RoleName.Criador,
      clients: [client],
      modules: [AppModule.Conteudo],
    });
    const ctx = await contextFor(creator);
    const asset = await createMediaAsset({ clientId: client.id });
    const post = await createPost({ clientId: client.id });
    await attachMediaToPost(post, asset);

    await expectNotForbidden(() => resolveMediaFile(ctx, asset.ulid, 'miniatura'));
    expect(can(ctx, mediaAssetPolicy, 'view', asset)).toBe(true);
    await expectForbidden(() => getMediaLibrary(ctx, { cliente: client.ulid }));
    // Envia pelo composer (área Calendário e posts), não pela Biblioteca.
    expect(canUploadToClient(ctx, client.id, AppModule.Conteudo)).toBe(true);
    expect(canUploadToClient(ctx, client.id)).toBe(false);
  });

  it('gestor com Galerias sem Clientes cria galeria escolhendo o cliente e recebe 403 na página do cliente', async () => {
    const gestor = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const ctx = await contextFor(gestor);
    expect((await listClientOptions(ctx)).map((option) => option.ulid)).toEqual([client.ulid]);
    const { gallery } = await createGalleryAction(ctx, {
      clientUlid: client.ulid,
      title: 'Sessão de dezembro',
      mode: 'delivery',
    });
    expect(gallery.clientId).toBe(client.id);
    await expectForbidden(() => getClientDetail(ctx, client.ulid));
    await expectForbidden(() => listClients(ctx));
  });

  it('envio com ?origem=galeria passa sem Biblioteca; sem origem (Biblioteca) é 403; origem inválida 422; item de pedido inexistente 404', async () => {
    const gestor = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const ctx = await contextFor(gestor);
    await expectNotForbidden(() =>
      resolveUploadTarget(ctx, {
        clientUlid: client.ulid,
        folderUlid: null,
        area: AppModule.Galerias,
      }),
    );
    await expectForbidden(() =>
      resolveUploadTarget(ctx, { clientUlid: client.ulid, folderUlid: null }),
    );

    await signIn(gestor.id);
    async function upload(query: Record<string, string>): Promise<number> {
      const params = new URLSearchParams({ cliente: client.ulid, ...query });
      const response = await uploadRoute(
        new Request(`http://localhost:3000/api/midia/enviar?${params.toString()}`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            origin: 'http://localhost:3000',
            'x-filename': 'foto.jpg',
            'content-type': 'application/octet-stream',
          },
          body: new Uint8Array(await jpeg(16, 16)),
          duplex: 'half',
        } as RequestInit),
      );
      return response.status;
    }
    expect(await upload({})).toBe(403);
    expect(await upload({ origem: 'biblioteca' })).toBe(403);
    expect(await upload({ origem: 'qualquer' })).toBe(422);
    // O envio por pedido (trilha A2) confere o item antes de ler o corpo.
    expect(await upload({ pedido: '01J00000000000000000000000' })).toBe(404);
    expect(storage.root()).not.toBe('');
  });

  it('a tenancy continua: módulo liberado não alcança outro cliente', async () => {
    const other = await createClient({ name: 'Outro cliente' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);
    const foreign = await createGallery({ clientId: other.id, state: 'published' });
    await expectForbidden(() => getGalleryAdmin(ctx, foreign.ulid));
    await expectForbidden(() =>
      createGalleryAction(ctx, { clientUlid: other.ulid, title: 'Intrusa', mode: 'delivery' }),
    );
  });

  it('usuário do cliente sem Calendário não baixa a mídia do post; com Calendário, baixa', async () => {
    const asset = await createMediaAsset({ clientId: client.id });
    const post = await createPost({ clientId: client.id, state: 'awaitingClient' });
    await attachMediaToPost(post, asset);
    const withoutPosts = await contextFor(
      await createUser({
        role: RoleName.ClientViewer,
        clients: [client],
        modules: [AppModule.Galerias],
      }),
    );
    const withPosts = await contextFor(
      await createUser({ role: RoleName.ClientViewer, clients: [client] }),
    );
    await expect(resolveMediaFile(withoutPosts, asset.ulid, 'original')).rejects.toMatchObject({
      status: 404,
    });
    // Autorizado: o que falta é o arquivo no disco (a mídia da fábrica não tem caminho).
    await expect(resolveMediaFile(withPosts, asset.ulid, 'original')).rejects.toMatchObject({
      status: 404,
    });
    await expectNotForbidden(() => resolveMediaFile(withPosts, asset.ulid, 'original'));
    expect(can(withPosts, postPolicy, 'view', post)).toBe(true);
    expect(can(withoutPosts, postPolicy, 'view', post)).toBe(false);
  });

  it('peopleWhoCan e moduleGrantedSql seguem o módulo, o teto do papel e as dependências', async () => {
    const full = await createUser({ role: RoleName.Gestor });
    const onlyPhotos = await createUser({ role: RoleName.Gestor, modules: [AppModule.Galerias] });
    const inactive = await createUser({ role: RoleName.Gestor, isActive: false });
    const portalAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });

    const posting = (await peopleWhoCan(getDb(), Permission.PostsView)).map((person) => person.id);
    expect(posting).toContain(full.id);
    expect(posting).not.toContain(onlyPhotos.id);
    expect(posting).not.toContain(inactive.id);

    const galleryDeciders = (
      await peopleWhoCan(getDb(), Permission.ApprovalsDecide, AppModule.Galerias)
    ).map((person) => person.id);
    expect(galleryDeciders).toContain(portalAdmin.id);

    // `users.invite` está na matriz do `client_admin`, mas nenhuma área dela cabe no portal (P-D20).
    const inviters = (await peopleWhoCan(getDb(), Permission.UsersInvite, AppModule.Clientes)).map(
      (person) => person.id,
    );
    expect(inviters).toContain(full.id);
    expect(inviters).not.toContain(portalAdmin.id);

    const granted = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(moduleGrantedSql(users.modules, AppModule.Aprovacoes));
    const ids = granted.map((row) => row.id);
    expect(ids).toContain(full.id);
    expect(ids).not.toContain(onlyPhotos.id);
  });

  it('painel da agência e início do portal mostram só os blocos dos módulos liberados', async () => {
    const onlyPhotos = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const dashboard = await getAgencyDashboard(await contextFor(onlyPhotos));
    expect(dashboard.showsPosts).toBe(false);
    expect(dashboard.showsTasks).toBe(false);

    const portalPhotos = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      modules: [AppModule.Galerias],
    });
    const home = await getPortalHome(await contextFor(portalPhotos));
    expect(home.showsApprovals).toBe(false);
    expect(home.showsPosts).toBe(false);
    expect(home.hasAreas).toBe(true);
  });

  it('portal só com Pedidos (LENTE-03): o "Seu painel" conta Pedidos como área (sem o vazio "Nenhuma área liberada")', async () => {
    const onlyRequests = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      modules: [AppModule.Briefings],
    });
    const home = await getPortalHome(await contextFor(onlyRequests));
    expect(home.hasAreas).toBe(true);
    expect(home.showsApprovals).toBe(false);
    expect(home.showsPosts).toBe(false);
  });

  it('exportação LGPD (SEG-01): gestor com módulos restritos recebe 403 na pré-checagem e na exportação; o gestor sem restrição exporta o financeiro', async () => {
    await createFinanceEntry({
      clientId: client.id,
      direction: FinanceDirection.Receivable,
      description: 'Mensalidade sigilosa',
    });
    const restricted = await contextFor(
      await createUser({
        role: RoleName.Gestor,
        clients: [client],
        modules: [AppModule.Clientes, AppModule.Conteudo],
      }),
    );
    // O gestor restrito edita o cliente (a página abre), mas não leva o .zip de todas as áreas.
    expect(can(restricted, clientPolicyForTest, 'update', client)).toBe(true);
    await expectForbidden(() => precheckClientExport(restricted, client.ulid));
    await expectForbidden(() =>
      startClientExport(restricted, client.ulid, { logger: captureLogger().logger }),
    );

    const full = await contextFor(await createUser({ role: RoleName.Gestor, clients: [client] }));
    await precheckClientExport(full, client.ulid);
    const result = await startClientExport(full, client.ulid, { logger: captureLogger().logger });
    const chunks: Uint8Array[] = [];
    const reader = result.stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(readZip(Buffer.concat(chunks)).allText()).toContain('Mensalidade sigilosa');
  });
});

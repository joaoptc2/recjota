import { and, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { hasModule } from '@/server/authz/modules';
import { getDb } from '@/server/db/client';
import { activityLog, approvalLinks, galleryReviewers, MorphType, users } from '@/server/db/schema';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { setUserModules } from '@/server/modules/users/actions/set-user-modules';
import { getClientPeople, getUserAccess, listAgencyUsers } from '@/server/modules/users/queries';
import { MESSAGES } from '@/server/modules/users/rules';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import { moduleCeiling } from '@/shared/rules/modules';
import { MODULES_TEXT, userAccessPath } from '@/shared/schemas/users';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createGallery,
  createGalleryReviewer,
  createUser,
  type UserRow,
} from '../../helpers/factories';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';

/**
 * Módulos por usuário (ESPEC-FASE-5, P-D9 a P-D11, P-D13, P-D16; trilha P2): "Salvar módulos"
 * (`setUserModules`), a página "Acesso de {nome}" (`getUserAccess`), o resumo da equipe e das
 * pessoas do cliente e o efeito da troca de papel nos módulos (`changeUserRole`).
 */

const T1 = new Date('2026-12-20T15:00:00.000Z');
const C = AppModule;

/** Todos os módulos da agência menos os dados (o "admin sem Financeiro"). */
function agencyWithout(...missing: AppModule[]): AppModule[] {
  return AppModule.values.filter((module) => !missing.includes(module));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

async function reload(user: UserRow): Promise<UserRow> {
  const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
  if (row === undefined) throw new Error('usuário sumiu');
  return row;
}

async function modulesOf(user: UserRow): Promise<string[] | null> {
  return (await reload(user)).modules ?? null;
}

async function moduleAudits(user: UserRow) {
  return getDb()
    .select({ properties: activityLog.properties, causerId: activityLog.causerId })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.event, 'modules_changed'),
        eq(activityLog.subjectType, MorphType.User),
        eq(activityLog.subjectId, user.id),
      ),
    );
}

describe('Salvar módulos (setUserModules)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('owner deixa um gestor só com Clientes e Galerias: grava na ordem do catálogo, audita antes e depois e vale na próxima requisição', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, name: 'Gabriel' });

    const result = await setUserModules(await contextFor(owner), gestor.ulid, {
      mode: 'custom',
      modules: [C.Galerias, C.Clientes],
      expected: '*',
    });

    expect(result).toEqual({
      message: 'Módulos de Gabriel salvos. A mudança vale na próxima página que a pessoa abrir.',
      changed: true,
      revoked: null,
    });
    expect(await modulesOf(gestor)).toEqual([C.Clientes, C.Galerias]);
    expect(await moduleAudits(gestor)).toEqual([
      {
        causerId: owner.id,
        properties: {
          attributes: { modules: [C.Clientes, C.Galerias] },
          old: { modules: null },
        },
      },
    ]);
    const next = await contextFor(await reload(gestor));
    expect(hasModule(next, C.Galerias)).toBe(true);
    expect(hasModule(next, C.Financeiro)).toBe(false);
    expect(hasModule(next, C.Conteudo)).toBe(false);

    // Voltar para "Todos os módulos que o papel permite" grava nulo (P-D16).
    const back = await setUserModules(await contextFor(owner), gestor.ulid, {
      mode: 'all',
      expected: 'clientes,galerias',
    });
    expect(back.changed).toBe(true);
    expect(await modulesOf(gestor)).toBeNull();
    expect(hasModule(await contextFor(await reload(gestor)), C.Financeiro)).toBe(true);
  });

  it('admin (com Configurações) restringe um criador; salvar a mesma lista diz que nada mudou e não audita de novo', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const criador = await createUser({ role: RoleName.Criador, name: 'Carla' });
    const ctx = await contextFor(admin);

    await setUserModules(ctx, criador.ulid, {
      mode: 'custom',
      modules: [C.Conteudo, C.Aprovacoes],
      expected: '*',
    });
    const again = await setUserModules(ctx, criador.ulid, {
      mode: 'custom',
      modules: [C.Aprovacoes, C.Conteudo],
      expected: 'conteudo,aprovacoes',
    });

    expect(again).toEqual({
      message: 'Carla já tinha esses módulos. Nada mudou.',
      changed: false,
      revoked: null,
    });
    expect(await moduleAudits(criador)).toHaveLength(1);
  });

  it('a própria pessoa, o proprietário e quem está sem papel não têm os módulos editados (422, com o motivo)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const otherOwner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const noRole = await createUser({ role: null, type: UserType.Agency });
    const input = { mode: 'custom', modules: [C.Clientes], expected: '*' };

    const self = await rejection(setUserModules(await contextFor(admin), admin.ulid, input));
    expect(self).toBeInstanceOf(DomainError);
    expect(self).toMatchObject({ code: 'cannot_change_own_modules', status: 422 });
    expect((self as Error).message).toBe(MESSAGES.cannotChangeOwnModules);

    const ownerTarget = await rejection(
      setUserModules(await contextFor(owner), otherOwner.ulid, input),
    );
    expect(ownerTarget).toMatchObject({ code: 'owner_has_all_modules', status: 422 });

    const roleless = await rejection(setUserModules(await contextFor(owner), noRole.ulid, input));
    expect(roleless).toMatchObject({ code: 'modules_without_role', status: 422 });

    expect(await modulesOf(otherOwner)).toBeNull();
    expect(await modulesOf(admin)).toBeNull();
  });

  it('gestor, criador e aprovador do cliente não editam módulos de ninguém (403); ULID malformado ou inexistente → 404', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const owner = await createUser({ role: RoleName.Owner });
    const input = { mode: 'custom', modules: [C.Conteudo], expected: '*' };

    for (const actor of [gestor, criador, approver]) {
      expect(
        await rejection(setUserModules(await contextFor(actor), viewer.ulid, input)),
        actor.role ?? '',
      ).toBeInstanceOf(ForbiddenError);
    }
    expect(
      await rejection(setUserModules(await contextFor(owner), 'nao-e-ulid', input)),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await rejection(setUserModules(await contextFor(owner), '01J00000000000000000000000', input)),
    ).toBeInstanceOf(NotFoundError);
    expect(await modulesOf(viewer)).toBeNull();
  });

  it('admin sem Configurações não abre a edição (403), mesmo sendo admin', async () => {
    const admin = await createUser({
      role: RoleName.Admin,
      modules: agencyWithout(C.Configuracoes),
    });
    const gestor = await createUser({ role: RoleName.Gestor });
    expect(
      await rejection(
        setUserModules(await contextFor(admin), gestor.ulid, {
          mode: 'custom',
          modules: [C.Clientes],
          expected: '*',
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);
  });

  it('sem escalada (P-D9): admin sem Financeiro não liga nem desliga Financeiro, não escolhe "todos", mas mexe nos outros e o Financeiro do alvo fica como estava', async () => {
    const admin = await createUser({ role: RoleName.Admin, modules: agencyWithout(C.Financeiro) });
    const gestor = await createUser({ role: RoleName.Gestor });
    const ctx = await contextFor(admin);
    const ceiling = moduleCeiling(UserType.Agency, RoleName.Gestor);

    const dropFinance = await rejection(
      setUserModules(ctx, gestor.ulid, {
        mode: 'custom',
        modules: ceiling.filter((m) => m !== C.Financeiro),
        expected: '*',
      }),
    );
    expect(dropFinance).toBeInstanceOf(ValidationError);
    expect((dropFinance as ValidationError).fieldErrors.modules).toEqual([
      'Você não tem o módulo Financeiro: só quem tem pode dar ou tirar. Peça ao proprietário.',
    ]);

    const all = await rejection(setUserModules(ctx, gestor.ulid, { mode: 'all', expected: '*' }));
    expect((all as ValidationError).fieldErrors.modules).toEqual([MESSAGES.modulesAllWithoutAll]);

    const keep = ceiling.filter((m) => m !== C.Galerias);
    await setUserModules(ctx, gestor.ulid, { mode: 'custom', modules: keep, expected: '*' });
    expect(await modulesOf(gestor)).toEqual(keep);
    expect(keep).toContain(C.Financeiro);
  });

  it('dependência, lista vazia, módulo fora do papel e chave desconhecida: 422 no campo, nada gravado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador });
    const ctx = await contextFor(owner);

    const dependency = await rejection(
      setUserModules(ctx, criador.ulid, {
        mode: 'custom',
        modules: [C.Aprovacoes],
        expected: '*',
      }),
    );
    expect((dependency as ValidationError).fieldErrors.modules).toEqual([
      'Aprovações precisa de Calendário e posts. Marque os dois ou desmarque Aprovações.',
    ]);

    const empty = await rejection(
      setUserModules(ctx, criador.ulid, { mode: 'custom', modules: [], expected: '*' }),
    );
    expect((empty as ValidationError).fieldErrors.modules).toEqual([
      'Escolha pelo menos um módulo. Para tirar todo o acesso, use Desativar na lista da equipe.',
    ]);

    const outside = await rejection(
      setUserModules(ctx, criador.ulid, {
        mode: 'custom',
        modules: [C.Clientes, C.Financeiro],
        expected: '*',
      }),
    );
    expect((outside as ValidationError).fieldErrors.modules).toEqual([
      'O papel Criador de conteúdo não abre Financeiro. Mude o papel antes ou desmarque o módulo.',
    ]);

    const unknown = await rejection(
      setUserModules(ctx, criador.ulid, {
        mode: 'custom',
        modules: ['clientes', 'xyz'],
        expected: '*',
      }),
    );
    expect(unknown).toBeInstanceOf(ValidationError);
    expect(JSON.stringify((unknown as ValidationError).fieldErrors)).toContain(
      MODULES_TEXT.invalidModule,
    );

    const repeated = await rejection(
      setUserModules(ctx, criador.ulid, {
        mode: 'custom',
        modules: ['clientes', 'clientes'],
        expected: '*',
      }),
    );
    expect(JSON.stringify((repeated as ValidationError).fieldErrors)).toContain(
      MODULES_TEXT.repeatedModule,
    );

    expect(await modulesOf(criador)).toBeNull();
    expect(await moduleAudits(criador)).toEqual([]);
  });

  it('pessoa do cliente não recebe módulo da agência (422 pela regra; o CHECK do banco também recusa)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });

    const refused = await rejection(
      setUserModules(await contextFor(owner), approver.ulid, {
        mode: 'custom',
        modules: [C.Conteudo, C.Clientes],
        expected: '*',
      }),
    );
    expect((refused as ValidationError).fieldErrors.modules?.[0]).toMatch(
      /^O papel Aprovador do cliente não abre /,
    );

    const direct = await settle(
      getDb().execute(
        sql`update users set modules = array['clientes']::text[] where id = ${approver.id}`,
      ),
    );
    expect(direct.ok).toBe(false);
    expect(sqlState(direct.ok ? null : direct.error)).toBe('23514');
  });

  it('mudou enquanto a tela estava aberta: 409 com o nome, nada gravado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({
      role: RoleName.Gestor,
      name: 'Gabriel',
      modules: [C.Clientes],
    });
    const error = await rejection(
      setUserModules(await contextFor(owner), gestor.ulid, {
        mode: 'custom',
        modules: [C.Galerias],
        expected: '*',
      }),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as Error).message).toBe(
      'Os módulos de Gabriel mudaram enquanto você editava. Atualize a página e confira antes de salvar.',
    );
    expect(await modulesOf(gestor)).toEqual([C.Clientes]);
  });

  it('pessoa do cliente: tirar Fotos revoga só os links de galeria (todos os clientes vinculados); os de aprovação continuam', async () => {
    const acme = await createClient({ name: 'Acme' });
    const bonsai = await createClient({ name: 'Bonsai' });
    const owner = await createUser({ role: RoleName.Owner });
    const approver = await createUser({
      role: RoleName.ClientAdmin,
      name: 'Marcos',
      email: 'marcos@acme.test',
      clients: [acme, bonsai],
    });
    const approval = await createApprovalLink({
      clientId: acme.id,
      post: null,
      recipientEmail: 'Marcos@Acme.test',
      recipientName: 'Marcos',
    });
    const acmeGallery = await createGallery({ clientId: acme.id, state: 'published' });
    const bonsaiGallery = await createGallery({ clientId: bonsai.id, state: 'published' });
    const acmeLink = await createGalleryReviewer({
      gallery: acmeGallery,
      email: 'MARCOS@acme.test',
    });
    const bonsaiLink = await createGalleryReviewer({
      gallery: bonsaiGallery,
      email: 'marcos@acme.test',
    });

    const keep = moduleCeiling(UserType.Client, RoleName.ClientAdmin).filter(
      (m) => m !== C.Galerias,
    );
    const result = await setUserModules(
      await contextFor(owner),
      approver.ulid,
      { mode: 'custom', modules: keep, expected: '*' },
      T1,
    );

    expect(result.message).toBe(
      'Módulos de Marcos salvos. A mudança vale na próxima página que a pessoa abrir. Os links de galeria enviados a essa pessoa deixaram de valer.',
    );
    expect(result.revoked).toEqual({ approvalLinks: 0, galleryLinks: 2, commercialLinks: 0 });
    for (const id of [acmeLink.reviewer.id, bonsaiLink.reviewer.id]) {
      const [row] = await getDb()
        .select({ revokedAt: galleryReviewers.linkRevokedAt })
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, id));
      expect(row?.revokedAt).toEqual(T1);
    }
    const [link] = await getDb()
      .select({ revokedAt: approvalLinks.revokedAt })
      .from(approvalLinks)
      .where(eq(approvalLinks.id, approval.link.id));
    expect(link?.revokedAt).toBeNull();
  });
});

describe('troca de papel e módulos (changeUserRole)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('virar proprietário apaga a lista na mesma gravação (P-D8) e a auditoria registra os módulos', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, modules: [C.Clientes] });

    await changeUserRole(await contextFor(owner), gestor.ulid, { role: RoleName.Owner });

    const row = await reload(gestor);
    expect(row.role).toBe(RoleName.Owner);
    expect(row.modules).toBeNull();
    const [log] = await getDb()
      .select({ properties: activityLog.properties })
      .from(activityLog)
      .where(and(eq(activityLog.event, 'role_changed'), eq(activityLog.subjectId, gestor.id)));
    expect(log?.properties).toMatchObject({
      attributes: { role: RoleName.Owner, modules: null },
      old: { role: RoleName.Gestor, modules: [C.Clientes] },
    });
  });

  it('rebaixar mantém a lista escolhida: o efetivo encolhe ao teto do papel novo e a mensagem diz quantos ficam (P-D11)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({
      role: RoleName.Admin,
      name: 'Ana',
      modules: [C.Clientes, C.Financeiro, C.Configuracoes],
    });

    const result = await changeUserRole(await contextFor(owner), admin.ulid, {
      role: RoleName.Criador,
    });

    expect(result.message).toBe(
      'Ana agora é Criador de conteúdo. Com este papel, a pessoa fica com 1 módulo. Revise em Editar acesso.',
    );
    // LENTE-07: o aviso leva ao "Editar acesso" da pessoa ("Revisar módulos" na tela).
    expect(result.reviewHref).toBe(`/painel/configuracoes/equipe/${admin.ulid}`);
    expect(await modulesOf(admin)).toEqual([C.Clientes, C.Financeiro, C.Configuracoes]);
    const ctx = await contextFor(await reload(admin));
    expect(hasModule(ctx, C.Clientes)).toBe(true);
    expect(hasModule(ctx, C.Financeiro)).toBe(false);
  });

  it('lista escolhida sem nada no papel novo: avisa que fica sem nenhum módulo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({
      role: RoleName.Gestor,
      name: 'Gil',
      modules: [C.Financeiro],
    });
    const result = await changeUserRole(await contextFor(owner), gestor.ulid, {
      role: RoleName.Criador,
    });
    expect(result.message).toBe(
      'Gil agora é Criador de conteúdo. Com este papel, a pessoa fica sem nenhum módulo e só vê o painel. Revise em Editar acesso.',
    );
    expect(result.reviewHref).toBe(`/painel/configuracoes/equipe/${gestor.ulid}`);
  });

  it('sem escalada na troca (revisão adversarial): admin sem Financeiro promove criador "todos" a gestor e a lista vira explícita sem Financeiro', async () => {
    const admin = await createUser({ role: RoleName.Admin, modules: agencyWithout(C.Financeiro) });
    const criador = await createUser({ role: RoleName.Criador, name: 'Caio' });

    const result = await changeUserRole(await contextFor(admin), criador.ulid, {
      role: RoleName.Gestor,
    });

    const stored = await modulesOf(criador);
    expect(stored).not.toBeNull();
    expect(stored).not.toContain(C.Financeiro);
    expect(stored).toEqual(
      moduleCeiling(UserType.Agency, RoleName.Gestor).filter((m) => m !== C.Financeiro),
    );
    expect(result.message).toMatch(
      /^Caio agora é Gestor de contas, com os módulos que você pode dar \(.+\)\. Para liberar outros, peça ao proprietário\.$/,
    );
  });

  it('owner promove sem restrição: a lista nula continua nula', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const criador = await createUser({ role: RoleName.Criador, name: 'Cris' });
    const result = await changeUserRole(await contextFor(owner), criador.ulid, {
      role: RoleName.Gestor,
    });
    expect(result.message).toBe('Cris agora é Gestor de contas.');
    expect(await modulesOf(criador)).toBeNull();
  });

  it('corrida: promover a proprietário enquanto outro salva os módulos — quem chega depois vê o proprietário e recebe 422, sem violar o CHECK', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor });
    const held = await holdLock([
      ['select id from users where id = $1 for update', [gestor.id]],
      ["update users set role = 'owner', modules = null where id = $1", [gestor.id]],
    ]);
    const saving = settle(
      setUserModules(await contextFor(owner), gestor.ulid, {
        mode: 'custom',
        modules: [C.Clientes],
        expected: '*',
      }),
    );
    await waitForLockWaiters(1);
    await held.release();
    const outcome = await saving;
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? null : outcome.error).toMatchObject({ code: 'owner_has_all_modules' });
    const row = await reload(gestor);
    expect(row.role).toBe(RoleName.Owner);
    expect(row.modules).toBeNull();
  });
});

describe('página "Acesso de {nome}" e resumos', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('getUserAccess: caixas com estado e motivo, modo, assinatura e o que a tela pode fazer', async () => {
    const admin = await createUser({ role: RoleName.Admin, modules: agencyWithout(C.Financeiro) });
    const gestor = await createUser({
      role: RoleName.Gestor,
      name: 'Gabriel',
      modules: [C.Clientes, C.Galerias],
    });

    const access = await getUserAccess(await contextFor(admin), gestor.ulid);

    expect(access).toMatchObject({
      name: 'Gabriel',
      type: UserType.Agency,
      role: RoleName.Gestor,
      roleLabel: 'Gestor de contas',
      audience: 'agency',
      mode: 'custom',
      signature: 'clientes,galerias',
      summary: `2 de ${moduleCeiling(UserType.Agency, RoleName.Gestor).length} módulos`,
      canEdit: true,
      canChooseAll: false,
      isOwner: false,
      isSelf: false,
    });
    const row = (key: AppModule) => access.modules.find((m) => m.key === key);
    expect(row(C.Galerias)).toMatchObject({ checked: true, state: 'livre', reason: null });
    expect(row(C.Financeiro)).toMatchObject({
      checked: false,
      state: 'autor-nao-tem',
      reason: 'Você não tem este módulo. Só quem tem pode dar ou tirar.',
    });
    expect(row(C.Configuracoes)).toMatchObject({
      state: 'fora-do-papel',
      reason: 'O papel Gestor de contas não abre Configurações e equipe.',
    });
    expect(row(C.Aprovacoes)).toMatchObject({
      checked: false,
      state: 'precisa-de',
      reason: 'Precisa de Calendário e posts.',
      requires: [C.Conteudo],
    });
    expect(access.roleOptions.map((o) => o.value)).toContain(RoleName.Criador);
  });

  it('getUserAccess: a própria pessoa e o proprietário abrem só para ler; gestor → 403; ULID ruim → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const admin = await createUser({ role: RoleName.Admin });
    const gestor = await createUser({ role: RoleName.Gestor });

    const self = await getUserAccess(await contextFor(admin), admin.ulid);
    expect(self).toMatchObject({ isSelf: true, canEdit: false, roleOptions: [] });
    const ownerPage = await getUserAccess(await contextFor(admin), owner.ulid);
    expect(ownerPage).toMatchObject({
      isOwner: true,
      canEdit: false,
      mode: 'all',
      summary: 'Todos os módulos',
    });
    expect(await rejection(getUserAccess(await contextFor(gestor), admin.ulid))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await rejection(getUserAccess(await contextFor(owner), 'x'))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it('getUserAccess de pessoa do cliente: rótulos do portal e os clientes no cabeçalho', async () => {
    const client = await createClient({ name: 'Acme' });
    const owner = await createUser({ role: RoleName.Owner });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const access = await getUserAccess(await contextFor(owner), viewer.ulid);
    expect(access).toMatchObject({ audience: 'portal', clientNames: ['Acme'], canEdit: true });
    expect(access.modules.map((m) => m.key)).toEqual([
      C.Conteudo,
      C.Aprovacoes,
      C.Galerias,
      C.Briefings,
      C.Comercial,
      C.Financeiro,
      C.Relatorios,
    ]);
    expect(access.modules.find((m) => m.key === C.Galerias)?.label).toBe(
      AppModule.labelFor(C.Galerias, 'portal'),
    );
  });

  it('lista da equipe: resumo dos módulos e "Editar acesso" só para quem pode editar (a própria linha sem link)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, modules: [C.Clientes, C.Galerias] });
    const criador = await createUser({ role: RoleName.Criador });

    const list = await listAgencyUsers(await contextFor(owner));
    const item = (user: UserRow) => list.find((u) => u.ulid === user.ulid);
    expect(item(owner)).toMatchObject({ modulesSummary: 'Todos os módulos', accessHref: null });
    expect(item(gestor)).toMatchObject({
      modulesSummary: `2 de ${moduleCeiling(UserType.Agency, RoleName.Gestor).length} módulos`,
      accessHref: userAccessPath(gestor.ulid),
    });
    expect(item(criador)).toMatchObject({
      modulesSummary: 'Todos os módulos',
      accessHref: `/painel/configuracoes/equipe/${criador.ulid}`,
    });

    const asGestor = await listAgencyUsers(await contextFor(gestor)).catch(() => []);
    for (const row of asGestor) {
      expect(row.accessHref).toBeNull();
    }
  });

  it('pessoas do cliente: resumo e link "Editar acesso" para owner; gestor vê o resumo sem o link', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const approver = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      modules: [C.Conteudo, C.Aprovacoes],
    });

    const people = await getClientPeople(await contextFor(owner), client.ulid);
    const row = people.members.find((m) => m.ulid === approver.ulid);
    expect(row).toMatchObject({
      modulesSummary: `2 de ${moduleCeiling(UserType.Client, RoleName.ClientAdmin).length} módulos`,
      accessHref: userAccessPath(approver.ulid),
    });

    const asGestor = await getClientPeople(await contextFor(gestor), client.ulid);
    expect(asGestor.members.find((m) => m.ulid === approver.ulid)?.accessHref).toBeNull();
  });
});

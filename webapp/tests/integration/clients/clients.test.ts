import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { activityLog, clientSettings, clients, MorphType } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { newUlid } from '@/server/lib/ulid';
import { createClient } from '@/server/modules/clients/actions/create-client';
import { saveClientSettings } from '@/server/modules/clients/actions/save-client-settings';
import { updateClient } from '@/server/modules/clients/actions/update-client';
import { createClientAction } from '@/server/modules/clients/form-actions';
import {
  getClientDetail,
  getClientForEdit,
  listClientOptions,
  listClients,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { ClientStatus, RoleName } from '@/shared/enums';
import { BR_DOCUMENT_MESSAGES } from '@/shared/rules/br-document';
import { CLIENT_DOCUMENT_TEXT } from '@/shared/schemas/clients';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  createPost,
  createSocialAccount,
  createUser,
  createClient as makeClient,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

async function fieldErrors(promise: Promise<unknown>) {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors;
}

const VALID = {
  name: '  Padaria Central ',
  legalName: 'Padaria Central LTDA',
  // CNPJ válido digitado com pontuação: grava normalizado (ESPEC-FASE-5, D-D3).
  document: '12.345.678/0001-95',
  timezone: 'America/Manaus',
  contractStart: '2026-03-01',
  status: 'active',
  notes: 'Atende de terça a domingo.',
  primaryColor: '#ab12cd',
};

describe('clientes: lista e detalhe', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('lista por nome sem diferenciar acentos/maiúsculas, com contagens, status e o rótulo de aprovação', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const zeta = await makeClient({ name: 'zeta Moda', status: ClientStatus.Churned });
    const ebano = await makeClient({ name: 'Ébano Café', settings: { approvalRequired: true } });
    const acme = await makeClient({
      name: 'Acme',
      status: ClientStatus.Paused,
      timezone: 'America/Manaus',
    });
    const archived = await makeClient({ name: 'Arquivado', deletedAt: new Date() });
    await createSocialAccount({ clientId: acme.id });
    await createSocialAccount({ clientId: acme.id, deletedAt: new Date() });
    await createPost({ clientId: acme.id });
    await createPost({ clientId: acme.id });
    await createPost({ clientId: acme.id, deletedAt: new Date() });
    await createPost({ clientId: archived.id });

    const page = await listClients(await contextFor(owner));
    expect(page.items.map((item) => item.name)).toEqual(['Acme', 'Ébano Café', 'zeta Moda']);
    expect(page.items[0]).toEqual({
      ulid: acme.ulid,
      name: 'Acme',
      status: 'paused',
      timezone: 'America/Manaus',
      approvalRequired: false,
      accountsCount: 1,
      postsCount: 2,
    });
    expect(page.items[1]).toMatchObject({
      approvalRequired: true,
      accountsCount: 0,
      postsCount: 0,
    });
    expect(page.items[2]).toMatchObject({ ulid: zeta.ulid, status: 'churned' });
    expect(page).toMatchObject({ canCreate: true, seesEveryClient: true });
    expect(ebano.ulid).toBe(page.items[1]?.ulid);
  });

  it('gestor vê só os clientes vinculados; criador sem vínculo não vê nada; client_admin não lista', async () => {
    const mine = await makeClient({ name: 'Meu Cliente' });
    const other = await makeClient({ name: 'Cliente Alheio' });
    await createPost({ clientId: other.id });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const criador = await createUser({ role: RoleName.Criador });

    const gestorPage = await listClients(await contextFor(gestor));
    expect(gestorPage.items.map((item) => item.name)).toEqual(['Meu Cliente']);
    expect(gestorPage).toMatchObject({ canCreate: false, seesEveryClient: false });

    const criadorPage = await listClients(await contextFor(criador));
    expect(criadorPage.items).toEqual([]);
    expect(criadorPage.seesEveryClient).toBe(false);

    // Admin enxerga todos e pode cadastrar; o estado vazio dele é outro (CLIENTES-281).
    const admin = await createUser({ role: RoleName.Admin });
    const adminPage = await listClients(await contextFor(admin));
    expect(adminPage.items).toHaveLength(2);
    expect(adminPage).toMatchObject({ canCreate: true, seesEveryClient: true });

    // Usuário inativo não passa na policy.
    const inativo = await createUser({ role: RoleName.Owner, isActive: false });
    expect(await rejection(listClients(await contextFor(inativo)))).toBeInstanceOf(ForbiddenError);
  });

  it('detalhe: 403 para gestor sem vínculo (por ULID direto), 200 para o vinculado e para o owner sem vínculo', async () => {
    const a = await makeClient({ name: 'Cliente A' });
    const b = await makeClient({ name: 'Cliente B', legalName: null });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [a] });
    const owner = await createUser({ role: RoleName.Owner });
    const acmeAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [a] });

    expect(await rejection(getClientDetail(await contextFor(gestor), b.ulid))).toBeInstanceOf(
      ForbiddenError,
    );
    expect((await getClientDetail(await contextFor(gestor), a.ulid)).name).toBe('Cliente A');
    const detail = await getClientDetail(await contextFor(owner), b.ulid);
    expect(detail).toMatchObject({ name: 'Cliente B', legalName: null });
    expect(detail).not.toHaveProperty('id');
    // Cliente do outro tenant para usuário do portal: 403 também.
    expect(await rejection(getClientDetail(await contextFor(acmeAdmin), b.ulid))).toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('detalhe: ULID inexistente, malformado ou de cliente excluído → 404', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const archived = await makeClient({ deletedAt: new Date() });
    for (const ulid of [newUlid(), 'nao-e-ulid', archived.ulid]) {
      expect(await rejection(getClientDetail(ctx, ulid))).toBeInstanceOf(NotFoundError);
    }
  });

  it('detalhe sem client_settings: Sim/Não como "Não" e padrões 48 h / 1 aprovador (CLIENTES-139, CLIENTES-185)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const bare = await makeClient({ brandColors: { primary: '' } });
    const detail = await getClientDetail(await contextFor(owner), bare.ulid);
    expect(detail.approval).toEqual({
      configured: false,
      approvalRequired: false,
      internalReviewRequired: false,
      approvalDeadlineHours: 48,
      minApprovals: 1,
      autoPublishOnApproval: false,
      brandGuidelines: null,
    });
    // Cor vazia conta como ausente (CLIENTES-308).
    expect(detail.primaryColor).toBeNull();
    expect(detail.permissions).toEqual({
      update: true,
      delete: true,
      export: true,
      editSettings: true,
      manageTeam: true,
    });

    const configured = await makeClient({
      settings: { approvalDeadlineHours: 24, autoPublishOnApproval: true, minApprovals: 2 },
    });
    expect(
      (await getClientDetail(await contextFor(owner), configured.ulid)).approval,
    ).toMatchObject({
      configured: true,
      approvalRequired: true,
      approvalDeadlineHours: 24,
      minApprovals: 2,
      autoPublishOnApproval: true,
    });
  });

  it('permissões no detalhe: criador vê mas não edita; gestor edita e gerencia a equipe', async () => {
    const client = await makeClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    expect((await getClientDetail(await contextFor(criador), client.ulid)).permissions).toEqual({
      update: false,
      delete: false,
      export: false,
      editSettings: false,
      manageTeam: false,
    });
    expect((await getClientDetail(await contextFor(gestor), client.ulid)).permissions).toEqual({
      update: true,
      delete: false,
      export: true,
      editSettings: true,
      manageTeam: true,
    });
    expect(
      await rejection(getClientForEdit(await contextFor(criador), client.ulid)),
    ).toBeInstanceOf(ForbiddenError);
  });
});

describe('clientes: cadastro, edição e configuração', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('owner cadastra: dados aparados, cor em maiúsculas, created_by, sem client_settings, auditoria created', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const created = await createClient(await contextFor(owner), VALID);
    expect(created).toMatchObject({
      name: 'Padaria Central',
      legalName: 'Padaria Central LTDA',
      document: '12345678000195',
      timezone: 'America/Manaus',
      contractStart: '2026-03-01',
      status: 'active',
      brandColors: { primary: '#AB12CD' },
      createdBy: owner.id,
      logoPath: null,
    });
    expect(created.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await getDb().select().from(clientSettings)).toHaveLength(0);

    const [log] = await getDb().select().from(activityLog);
    expect(log).toMatchObject({
      logName: 'Client',
      event: 'created',
      description: 'created',
      subjectType: MorphType.Client,
      subjectId: created.id,
      causerId: owner.id,
    });
    expect(log?.properties).toEqual({
      attributes: {
        name: 'Padaria Central',
        legal_name: 'Padaria Central LTDA',
        document: '12345678000195',
        status: 'active',
        timezone: 'America/Manaus',
        notes: 'Atende de terça a domingo.',
        brand_colors: { primary: '#AB12CD' },
      },
    });
  });

  it('cadastro: campos opcionais vazios viram nulo; sem cor, brand_colors nulo', async () => {
    const admin = await createUser({ role: RoleName.Admin });
    const created = await createClient(await contextFor(admin), {
      name: 'Só Nome',
      timezone: 'America/Sao_Paulo',
      status: 'paused',
      legalName: '  ',
      document: '',
      contractStart: '',
      notes: '',
      primaryColor: '',
    });
    expect(created).toMatchObject({
      legalName: null,
      document: null,
      contractStart: null,
      notes: null,
      brandColors: null,
      status: 'paused',
    });
  });

  it('cadastro: gestor, criador e client_admin recebem 403 e nada é gravado', async () => {
    const client = await makeClient();
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      const user = await createUser({ role, clients: [client] });
      expect(await rejection(createClient(await contextFor(user), VALID))).toBeInstanceOf(
        ForbiddenError,
      );
    }
    expect(await getDb().select().from(clients)).toHaveLength(1);
  });

  it('cadastro: mensagens de validação em pt-BR, nada gravado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const errors = await fieldErrors(
      createClient(ctx, {
        name: ' ',
        document: 'x'.repeat(33),
        timezone: 'Lua/Base',
        contractStart: '2026-02-30',
        status: 'sumido',
        primaryColor: 'roxo',
      }),
    );
    expect(errors).toEqual({
      name: ['Informe o nome do cliente.'],
      document: ['O documento pode ter no máximo 32 caracteres. Confira o CNPJ ou CPF digitado.'],
      timezone: ['Fuso horário desconhecido. Escolha um fuso da lista.'],
      contractStart: [
        'Data inválida. Escolha a data de início do contrato no calendário ou deixe em branco.',
      ],
      status: ['Escolha uma situação válida para o cliente.'],
      primaryColor: ['A cor precisa estar no formato #RRGGBB, por exemplo #0A0A0A.'],
    });
    expect(await getDb().select().from(clients)).toHaveLength(0);
    expect(await getDb().select().from(activityLog)).toHaveLength(0);
  });

  it('edição: gestor vinculado edita (auditoria só do que mudou); outras chaves de brand_colors ficam', async () => {
    const client = await makeClient({
      name: 'Acme',
      brandColors: { primary: '#111111', secondary: '#222222' },
      status: ClientStatus.Active,
    });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const result = await updateClient(await contextFor(gestor), client.ulid, {
      name: 'Acme',
      legalName: client.legalName ?? '',
      document: client.document ?? '',
      timezone: client.timezone,
      contractStart: client.contractStart ?? '',
      status: 'paused',
      notes: '',
      primaryColor: '#00ff00',
    });
    expect(result.message).toBe('Dados do cliente salvos.');
    expect(result.client).toMatchObject({
      status: 'paused',
      brandColors: { primary: '#00FF00', secondary: '#222222' },
    });

    const logs = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, client.id), eq(activityLog.event, 'updated')));
    expect(logs).toHaveLength(1);
    // CLIENTES-247: valores antes e depois só do que mudou.
    expect(logs[0]?.properties).toEqual({
      attributes: { status: 'paused', brand_colors: { primary: '#00FF00', secondary: '#222222' } },
      old: { status: 'active', brand_colors: { primary: '#111111', secondary: '#222222' } },
    });
    expect(logs[0]?.causerId).toBe(gestor.id);

    // Sem cor: tira só a primária.
    await updateClient(await contextFor(gestor), client.ulid, {
      name: 'Acme',
      timezone: client.timezone,
      status: 'paused',
      primaryColor: '',
    });
    const [after] = await getDb().select().from(clients).where(eq(clients.id, client.id));
    expect(after?.brandColors).toEqual({ secondary: '#222222' });
  });

  it('edição: gestor de outro cliente e criador recebem 403 (por ULID direto); cliente excluído → 404', async () => {
    const a = await makeClient({ name: 'A' });
    const b = await makeClient({ name: 'B' });
    const gestorA = await createUser({ role: RoleName.Gestor, clients: [a] });
    const criadorB = await createUser({ role: RoleName.Criador, clients: [b] });
    const input = { name: 'Invadido', timezone: 'America/Sao_Paulo', status: 'active' };
    expect(await rejection(updateClient(await contextFor(gestorA), b.ulid, input))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await rejection(updateClient(await contextFor(criadorB), b.ulid, input))).toBeInstanceOf(
      ForbiddenError,
    );
    const [unchanged] = await getDb().select().from(clients).where(eq(clients.id, b.id));
    expect(unchanged?.name).toBe('B');

    const owner = await createUser({ role: RoleName.Owner });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, b.id));
    expect(await rejection(updateClient(await contextFor(owner), b.ulid, input))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it('configuração: a primeira gravação cria a linha (auditoria created); a seguinte atualiza (updated)', async () => {
    const client = await makeClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);

    const first = await saveClientSettings(ctx, client.ulid, {
      approvalRequired: 'on',
      internalReviewRequired: 'on',
      approvalDeadlineHours: '24',
      brandGuidelines: '  Sem gírias. ',
    });
    expect(first.message).toBe(
      'Configuração de aprovação salva. Ela vale para os próximos posts e pedidos de aprovação.',
    );
    expect(first.settings).toMatchObject({
      clientId: client.id,
      approvalRequired: true,
      internalReviewRequired: true,
      autoPublishOnApproval: false,
      approvalDeadlineHours: 24,
      minApprovals: 1,
      brandGuidelines: 'Sem gírias.',
    });

    await saveClientSettings(ctx, client.ulid, {
      approvalRequired: 'on',
      internalReviewRequired: undefined,
      autoPublishOnApproval: 'on',
      approvalDeadlineHours: '24',
      brandGuidelines: 'Sem gírias.',
    });
    const rows = await getDb().select().from(clientSettings);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ internalReviewRequired: false, autoPublishOnApproval: true });

    const logs = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.logName, 'ClientSetting'))
      .orderBy(activityLog.id);
    expect(logs.map((log) => log.event)).toEqual(['created', 'updated']);
    expect(logs[0]?.properties).toEqual({
      attributes: {
        approval_required: true,
        internal_review_required: true,
        approval_deadline_hours: 24,
        auto_publish_on_approval: false,
        min_approvals: 1,
      },
    });
    expect(logs[1]?.properties).toEqual({
      attributes: { internal_review_required: false, auto_publish_on_approval: true },
      old: { internal_review_required: true, auto_publish_on_approval: false },
    });
  });

  it('configuração: prazo inválido recusado com mensagem; criador e gestor alheio recebem 403', async () => {
    const client = await makeClient();
    const owner = await createUser({ role: RoleName.Owner });
    for (const [value, message] of [
      ['', 'Informe o prazo de decisão em horas.'],
      ['0', 'O prazo de decisão precisa ser de pelo menos 1 hora.'],
      ['721', 'O prazo de decisão pode ser de no máximo 720 horas (30 dias).'],
      ['1.5', 'O prazo de decisão precisa ser um número inteiro de horas, entre 1 e 720.'],
    ] as const) {
      const errors = await fieldErrors(
        saveClientSettings(await contextFor(owner), client.ulid, { approvalDeadlineHours: value }),
      );
      expect(errors.approvalDeadlineHours).toEqual([message]);
    }
    expect(await getDb().select().from(clientSettings)).toHaveLength(0);

    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const gestorAlheio = await createUser({ role: RoleName.Gestor });
    for (const user of [criador, gestorAlheio]) {
      expect(
        await rejection(
          saveClientSettings(await contextFor(user), client.ulid, { approvalDeadlineHours: '12' }),
        ),
      ).toBeInstanceOf(ForbiddenError);
    }
  });

  it('formulário de edição traz os valores gravados e os padrões da configuração', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const client = await makeClient({
      name: 'Acme',
      legalName: null,
      document: null,
      notes: null,
      contractStart: null,
      brandColors: { primary: '#b45309' },
    });
    const data = await getClientForEdit(await contextFor(owner), client.ulid);
    expect(data.form).toEqual({
      name: 'Acme',
      legalName: '',
      document: '',
      timezone: 'America/Sao_Paulo',
      contractStart: '',
      status: 'active',
      notes: '',
      primaryColor: '#B45309',
    });
    expect(data.settings).toEqual({
      approvalRequired: true,
      internalReviewRequired: false,
      approvalDeadlineHours: 48,
      autoPublishOnApproval: false,
      brandGuidelines: '',
    });
    expect(data.canEditSettings).toBe(true);
    expect(data.logoUrl).toBeNull();
  });
});

describe('documento do cliente: CNPJ como padrão (ESPEC-FASE-5, D-D3 e D-D12)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  const BASE = { name: 'Clínica Sol', timezone: 'America/Recife', status: 'active' } as const;

  it('cadastro: CNPJ formatado, CPF e CNPJ alfanumérico em minúsculas gravam normalizados', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const cnpj = await createClient(ctx, { ...BASE, document: ' 12.345.678/0001-95 ' });
    expect(cnpj.document).toBe('12345678000195');
    const cpf = await createClient(ctx, { ...BASE, name: 'Dra. Ana', document: '123.456.789-09' });
    expect(cpf.document).toBe('12345678909');
    const alpha = await createClient(ctx, {
      ...BASE,
      name: 'Nova',
      document: '12.abc.345/01de-35',
    });
    expect(alpha.document).toBe('12ABC34501DE35');
    // Controles (o NUL dava 500 no Postgres) saem antes de conferir.
    const withNul = await createClient(ctx, {
      ...BASE,
      name: 'Com NUL',
      document: '529.982\u0000.247-25',
    });
    expect(withNul.document).toBe('52998224725');
  });

  it('cadastro: inválido → 422 no campo com a mensagem da D.5, sem repetir o valor e sem gravar', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    expect(
      await fieldErrors(createClient(ctx, { ...BASE, document: '12.345.678/0001-90' })),
    ).toEqual({ document: [BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf] });
    expect(await fieldErrors(createClient(ctx, { ...BASE, document: '1234-5678' }))).toEqual({
      document: [BR_DOCUMENT_MESSAGES.wrongLength(8)],
    });
    // Pela Server Action: a mensagem e os erros não repetem o documento (os campos voltam no
    // `values`, para o formulário reaparecer com o que foi digitado).
    resetFakeRequest();
    const { token } = await createSession(owner.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const formData = new FormData();
    for (const [key, value] of Object.entries({ ...BASE, document: '98.765.432/1098-76' })) {
      formData.set(key, value);
    }
    const result = await createClientAction(formData);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(422);
      expect(JSON.stringify([result.message, result.errors])).not.toMatch(/98\.?765/);
      expect(result.errors.document).toEqual([BR_DOCUMENT_MESSAGES.invalidCnpjOrCpf]);
    }
    expect(await getDb().select().from(clients)).toHaveLength(0);
  });

  it('edição: valor antigo fora do padrão não trava a edição dos outros campos e não muda', async () => {
    const client = await makeClient({ name: 'Legado', document: 'abc-123' });
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { client: after } = await updateClient(ctx, client.ulid, {
      ...BASE,
      name: 'Legado Novo Nome',
      document: 'abc-123',
    });
    expect(after).toMatchObject({ name: 'Legado Novo Nome', document: 'abc-123' });
    // A mesma coisa digitada de outro jeito (normalizado igual) também mantém o gravado.
    const again = await updateClient(ctx, client.ulid, { ...BASE, document: 'ABC 123' });
    expect(again.client.document).toBe('abc-123');
    const [log] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.subjectId, client.id), eq(activityLog.event, 'updated')))
      .limit(1);
    expect(log?.properties).not.toHaveProperty('attributes.document');

    // Trocar o legado por um inválido → 422; por um válido → normalizado; vazio → apaga.
    expect(
      await fieldErrors(updateClient(ctx, client.ulid, { ...BASE, document: 'abc-124' })),
    ).toEqual({ document: [BR_DOCUMENT_MESSAGES.wrongLength(6)] });
    const valid = await updateClient(ctx, client.ulid, { ...BASE, document: '529.982.247-25' });
    expect(valid.client.document).toBe('52998224725');
    const cleared = await updateClient(ctx, client.ulid, { ...BASE, document: '' });
    expect(cleared.client.document).toBeNull();
  });

  it('edição: gestor sem vínculo recebe 403 (não 404 nem 422), mesmo com documento inválido', async () => {
    const own = await makeClient({ name: 'Do gestor' });
    const other = await makeClient({ name: 'Alheio', document: '12345678000195' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [own] });
    expect(
      await rejection(
        updateClient(await contextFor(gestor), other.ulid, { ...BASE, document: 'lixo' }),
      ),
    ).toBeInstanceOf(ForbiddenError);
    const [unchanged] = await getDb().select().from(clients).where(eq(clients.id, other.id));
    expect(unchanged?.document).toBe('12345678000195');
  });

  it('detalhe e edição: documento formatado, linha "Pessoa jurídica · CNPJ …" e os avisos', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const pj = await makeClient({ name: 'PJ', document: '12345678000195' });
    const pf = await makeClient({ name: 'PF', document: '123.456.789-09' });
    const none = await makeClient({ name: 'Sem', document: null });
    const legacy = await makeClient({ name: 'Antigo', document: 'abc-123' });
    const ctx = await contextFor(owner);

    expect(await getClientDetail(ctx, pj.ulid)).toMatchObject({
      document: '12.345.678/0001-95',
      documentLine: 'Pessoa jurídica · CNPJ 12.345.678/0001-95',
      documentMissing: false,
      documentWarning: null,
    });
    expect(await getClientDetail(ctx, pf.ulid)).toMatchObject({
      documentLine: 'Pessoa física · CPF 123.456.789-09',
      documentWarning: null,
    });
    expect(await getClientDetail(ctx, none.ulid)).toMatchObject({
      document: null,
      documentLine: '—',
      documentMissing: true,
      documentWarning: CLIENT_DOCUMENT_TEXT.missing,
    });
    expect(await getClientDetail(ctx, legacy.ulid)).toMatchObject({
      document: 'abc-123',
      documentLine: 'abc-123',
      documentMissing: false,
      documentWarning: CLIENT_DOCUMENT_TEXT.legacyInvalid,
    });
    // Quem abre mas não edita (criador vinculado) não ouve "Toque em Editar".
    const criador = await createUser({ role: RoleName.Criador, clients: [none] });
    expect((await getClientDetail(await contextFor(criador), none.ulid)).documentWarning).toBe(
      CLIENT_DOCUMENT_TEXT.missingReadOnly,
    );

    expect((await getClientForEdit(ctx, pj.ulid)).form.document).toBe('12.345.678/0001-95');
    expect((await getClientForEdit(ctx, legacy.ulid)).form.document).toBe('abc-123');
  });
});

describe('seletor de cliente das telas por cliente', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('opções = clientes alcançados por nome; agregado ou primeiro conforme a tela; alheio → 403, inexistente → 404', async () => {
    const zeta = await makeClient({ name: 'Zeta' });
    const acme = await makeClient({ name: 'acme' });
    const alheio = await makeClient({ name: 'Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [zeta, acme] });
    const ctx = await contextFor(gestor);

    expect(await listClientOptions(ctx)).toEqual([
      { ulid: acme.ulid, name: 'acme' },
      { ulid: zeta.ulid, name: 'Zeta' },
    ]);
    expect((await resolveClientSelection(ctx, undefined, 'optional')).selected).toBeNull();
    expect((await resolveClientSelection(ctx, '  ', 'required')).selected?.ulid).toBe(acme.ulid);
    // Malformado: agregado com "Todos" (TELAS-053) e 404 na tela de um cliente só (MIDIA-029).
    expect((await resolveClientSelection(ctx, 'lixo', 'optional')).selected).toBeNull();
    expect(await rejection(resolveClientSelection(ctx, 'lixo', 'required'))).toBeInstanceOf(
      NotFoundError,
    );
    expect((await resolveClientSelection(ctx, zeta.ulid, 'optional')).selected?.ulid).toBe(
      zeta.ulid,
    );
    expect(await rejection(resolveClientSelection(ctx, alheio.ulid, 'optional'))).toBeInstanceOf(
      ForbiddenError,
    );
    expect(await rejection(resolveClientSelection(ctx, newUlid(), 'required'))).toBeInstanceOf(
      NotFoundError,
    );

    const semCliente = await createUser({ role: RoleName.Criador });
    expect(
      await resolveClientSelection(await contextFor(semCliente), undefined, 'required'),
    ).toEqual({ options: [], selected: null });
  });
});

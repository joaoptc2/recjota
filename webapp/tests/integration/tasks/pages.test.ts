import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import NewBriefPage from '@/app/painel/briefings/novo/page';
import BriefsPage from '@/app/painel/briefings/page';
import EventPage from '@/app/painel/calendario/eventos/[ulid]/page';
import NewEventPage from '@/app/painel/calendario/eventos/novo/page';
import CalendarPage from '@/app/painel/calendario/page';
import EditCampaignPage from '@/app/painel/campanhas/[ulid]/editar/page';
import NewCampaignPage from '@/app/painel/campanhas/nova/page';
import CampaignsPage from '@/app/painel/campanhas/page';
import TasksPage from '@/app/painel/tarefas/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { briefs, calendarEvents } from '@/server/db/schema';
import { BriefStatus, RoleName, TaskStatus } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createCampaign, createClient, createTask, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));

/**
 * As telas de tarefas, campanhas, briefings e eventos renderizadas no
 * servidor com o usuário do cookie (o `Phase2PagesTest` e os `assertSee` do
 * Laravel): cabeçalho, seletor, quadro, formulários, estados vazios, quem vê
 * cada botão, e a página provisória "em breve" que não existe mais.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

const query = (values: Record<string, string> = {}) => ({ searchParams: Promise.resolve(values) });
const ulidParams = (ulid: string) => ({ params: Promise.resolve({ ulid }) });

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

describe('/painel/tarefas', () => {
  it('abre para o gestor com "Tarefas", "Todos os clientes", seletor, filtro e as 4 colunas (POSTS-196, POSTS-283, TELAS-257)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    await createTask({ clientId: acme.id, title: 'Fechar pauta', dueAt: null });
    await signIn(gestor.id);

    const html = markup(await TasksPage(query()));
    expect(html).toContain('>Tarefas</h1>');
    expect(html).toContain('Todos os clientes');
    expect(html).not.toContain('chega na Fase');
    expect(html).toMatch(/<option value="" selected="">Todos os clientes<\/option>/);
    expect(html).toContain('aria-label="Filtro das tarefas"');
    expect(html).toMatch(/aria-current="page"[^>]*>Todas as tarefas<\/a>/);
    expect(html).toContain('href="/painel/tarefas?mine=1"');
    // O rótulo e a contagem separados por espaço: o nome da região é "A fazer 1", não
    // "A fazer1" (o h2 dá o nome da coluna pelo aria-labelledby).
    for (const label of ['A fazer', 'Em andamento', 'Em revisão', 'Concluída']) {
      expect(html).toContain(`>${label} <span`);
    }
    expect(html).toContain('>Fechar pauta</p>');
    expect(html).toContain('>vazio</p>');
    // Visão agregada: sem "Nova tarefa", com o que fazer.
    expect(html).not.toContain('Nova tarefa');
    expect(html).toContain('Para criar uma tarefa, escolha o cliente no seletor acima.');
    // Puxador de mover para quem tem tasks.manage.
    expect(html).toContain('aria-label="Mover a tarefa “Fechar pauta” (agora em A fazer)"');
  });

  it('com cliente: "Nova tarefa" e o seletor mantém "Só as minhas" (POSTS-197, TELAS-384)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    await createTask({
      clientId: acme.id,
      title: 'Minha',
      assigneeId: gestor.id,
      status: TaskStatus.Review,
    });
    await createTask({ clientId: acme.id, title: 'De ninguém' });
    await signIn(gestor.id);

    const html = markup(await TasksPage(query({ cliente: acme.ulid, mine: '1' })));
    expect(html).toContain('Acme Café');
    expect(html).toContain('Nova tarefa');
    expect(html).toContain('<input type="hidden" name="mine" value="1"/>');
    expect(html).toMatch(/aria-current="page"[^>]*>Só as minhas<\/a>/);
    expect(html).toContain('>Minha</p>');
    expect(html).not.toContain('>De ninguém</p>');
  });

  it('sem clientes: o estado vazio diz o próximo passo; sem papel → 403', async () => {
    const lonely = await createUser({ role: RoleName.Criador });
    await signIn(lonely.id);
    expect(markup(await TasksPage(query()))).toContain('Nenhum cliente atribuído a você');
    const noRole = await createUser();
    await signIn(noRole.id);
    expect(await httpError(TasksPage(query()))).toBe(403);
  });
});

describe('/painel/campanhas', () => {
  it('lista com situação, período e links; "Nova campanha" para o gestor; o criador só vê', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const campaign = await createCampaign({
      clientId: acme.id,
      name: 'Lançamento de inverno',
      startsAt: null,
      endsAt: null,
    });
    await signIn(gestor.id);

    const html = markup(await CampaignsPage(query({ aviso: 'campanha-criada' })));
    expect(html).toContain('>Campanhas</h1>');
    expect(html).toContain('Campanha criada.');
    expect(html).toContain('Lançamento de inverno');
    expect(html).toContain('Sem período definido · Nenhum post ainda');
    expect(html).toContain('>Nova campanha</a>');
    expect(html).toContain(`href="/painel/campanhas/${campaign.ulid}/editar"`);
    expect(html).toContain('Ver no calendário');

    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    const forCreator = markup(await CampaignsPage(query()));
    expect(forCreator).toContain('Lançamento de inverno');
    expect(forCreator).not.toContain('Nova campanha');
    expect(forCreator).not.toContain('/editar"');
    expect(await httpError(NewCampaignPage(query()))).toBe(403);
    expect(await httpError(EditCampaignPage(ulidParams(campaign.ulid)))).toBe(403);
  });

  it('sem campanha: estado vazio com o próximo passo; nova e edição com os campos', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    expect(markup(await CampaignsPage(query()))).toContain('Nenhuma campanha ainda');

    const create = markup(await NewCampaignPage(query({ cliente: acme.ulid })));
    expect(create).toContain('Nova campanha');
    expect(create).toMatch(/<option value="[0-9A-Z]{26}" selected="">Acme Café<\/option>/);
    expect(create).toContain('maxLength="255"');
    expect(create).toContain('Criar campanha');

    const campaign = await createCampaign({ clientId: acme.id, name: 'Inverno', objective: null });
    const edit = markup(await EditCampaignPage(ulidParams(campaign.ulid)));
    expect(edit).toContain('value="Inverno"');
    expect(edit).toContain('Salvar campanha');
    expect(edit).not.toContain('name="clientUlid"');
    expect(await httpError(EditCampaignPage(ulidParams('01JZZZZZZZZZZZZZZZZZZZZZZZ')))).toBe(404);
  });
});

describe('/painel/briefings', () => {
  it('lista com filtro, situação, "Novo briefing" e a troca de situação para o gestor', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme], name: 'Gabriel' });
    await getDb()
      .insert(briefs)
      .values({
        clientId: acme.id,
        title: 'Campanha de inverno',
        body: 'Linha 1\nLinha 2',
        status: BriefStatus.Submitted,
        submittedBy: gestor.id,
        submittedAt: new Date('2026-03-10T12:00:00Z'),
      });
    await signIn(gestor.id);

    const html = markup(await BriefsPage(query()));
    expect(html).toContain('>Briefings</h1>');
    expect(html).toContain('aria-label="Situação dos briefings"');
    expect(html).toMatch(/aria-current="page"[^>]*>Abertos<\/a>/);
    expect(html).toContain('Campanha de inverno');
    expect(html).toContain('Enviado por Gabriel em 10/03/2026 09:00');
    expect(html).toContain('Linha 1\nLinha 2');
    expect(html).toContain('>Novo briefing</a>');
    expect(html).toContain('Mudar situação');

    const archivedView = markup(await BriefsPage(query({ situacao: 'arquivados' })));
    expect(archivedView).toContain('Nenhum briefing arquivado');

    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    const forCreator = markup(await BriefsPage(query()));
    expect(forCreator).toContain('Campanha de inverno');
    expect(forCreator).not.toContain('Mudar situação');
    expect(forCreator).not.toContain('Novo briefing');
    expect(await httpError(NewBriefPage(query()))).toBe(403);
  });

  it('novo briefing com cliente, título e texto', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    const html = markup(await NewBriefPage(query()));
    expect(html).toContain('Novo briefing');
    expect(html).toContain('Registrar briefing');
    expect(html).toContain('maxLength="10000"');
  });
});

describe('eventos no calendário', () => {
  it('o calendário mostra o evento no dia, "Novo evento" para o gestor e o aviso da URL', async () => {
    const acme = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const [event] = await getDb()
      .insert(calendarEvents)
      .values({
        clientId: acme.id,
        title: 'Reunião de pauta',
        type: 'meeting',
        startsAt: new Date('2026-03-10T17:00:00Z'),
      })
      .returning();
    await signIn(gestor.id);

    const html = markup(
      await CalendarPage(query({ anchor: '2026-03-10', aviso: 'evento-criado' })),
    );
    expect(html).toContain('Evento criado.');
    expect(html).toContain(`href="/painel/calendario/eventos/novo?cliente=${acme.ulid}"`);
    expect(html).toContain('>Novo evento</a>');
    expect(html).toContain(`data-event="${event?.ulid}"`);
    expect(html).toContain('14:00 Reunião de pauta');
    expect(html).toContain(', evento: Reunião');

    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    const forCreator = markup(await CalendarPage(query({ anchor: '2026-03-10' })));
    expect(forCreator).toContain(`data-event="${event?.ulid}"`);
    expect(forCreator).not.toContain('Novo evento');
    expect(await httpError(NewEventPage(query()))).toBe(403);
    const page = markup(await EventPage(ulidParams(event?.ulid ?? '')));
    expect(page).toContain('Seu papel vê os eventos do calendário, mas não os cria nem muda');
    expect(page).not.toContain('Salvar evento');
  });

  it('novo evento e página do evento para o gestor; alheio → 403; inexistente → 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    const create = markup(await NewEventPage(query({ dia: '2026-03-15' })));
    expect(create).toContain('Novo evento');
    expect(create).toContain('value="2026-03-15"');
    expect(create).toContain('>Data comemorativa</option>');
    expect(create).toContain('Criar evento');

    const [event] = await getDb()
      .insert(calendarEvents)
      .values({
        clientId: acme.id,
        title: 'Prazo',
        startsAt: new Date('2026-03-15T03:00:00Z'),
        allDay: true,
      })
      .returning();
    const page = markup(await EventPage(ulidParams(event?.ulid ?? '')));
    expect(page).toContain('15/03/2026, dia inteiro (horário de Brasília)');
    expect(page).toContain('Salvar evento');
    expect(page).toContain('Excluir evento');

    const outro = await createClient();
    const [alheio] = await getDb()
      .insert(calendarEvents)
      .values({ clientId: outro.id, title: 'Alheio', startsAt: new Date() })
      .returning();
    expect(await httpError(EventPage(ulidParams(alheio?.ulid ?? '')))).toBe(403);
    expect(await httpError(EventPage(ulidParams('01JZZZZZZZZZZZZZZZZZZZZZZZ')))).toBe(404);
  });
});

import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { gerarRelatorioPdf } from '@/app/_actions/reports';
import { GET as listRoute } from '@/app/painel/relatorios/[ulid]/pdfs/route';
import AgencyReportsPage from '@/app/painel/relatorios/page';
import PortalReportsPage from '@/app/portal/relatorios/page';
import { HEAD as downloadHead, GET as downloadRoute } from '@/app/relatorios/[ulid]/baixar/route';
import { ERROR_CONTENT, PORTAL_FORBIDDEN_CONTENT } from '@/components/errors/error-content';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, ReportRequestStatus, reportRequests, reports } from '@/server/db/schema';
import { newUlid } from '@/server/lib/ulid';
import { listClientReports } from '@/server/modules/reports/queries';
import { getStorage } from '@/server/storage';
import { RoleName } from '@/shared/enums';
import type { ReportListView } from '@/shared/report-view';
import { loginUrl, ROUTES } from '@/shared/routes';
import { REPORT_MESSAGES } from '@/shared/rules/reports';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createSocialAccount, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/relatorios',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));

/**
 * Download do PDF (`GET /relatorios/<ulid>/baixar`, ReportsTest::test_gerar_pdf_sob_demanda_grava_o_relatorio_white_label_e_o_download_respeita_a_policy;
 * METRICAS-108, METRICAS-151, METRICAS-253, METRICAS-291), a lista que a agência confere durante
 * a geração e a seção "Relatórios em PDF" nas duas telas (TELAS-150, TELAS-181), com o relógio
 * parado em 05/10/2026 15:00 UTC.
 */

const NOW = new Date('2026-10-05T15:00:00.000Z');
const MISSING = '01J0000000000000000000000Z';
const PDF = Buffer.from(`%PDF-1.4\n${'relatorio '.repeat(300)}\n%%EOF`);

type Element = Parameters<typeof renderToStaticMarkup>[0];
const markup = (element: unknown) =>
  renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
const params = (value: Record<string, string> = {}) => ({ searchParams: Promise.resolve(value) });

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function seedReport(clientId: number, month: string, attrs: { sentAt?: Date } = {}) {
  const path = `clients/${clientId}/relatorios/${month}-${newUlid().slice(-12).toLowerCase()}.pdf`;
  await getStorage().write(path, PDF);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  const [row] = await getDb()
    .insert(reports)
    .values({
      ulid: newUlid(),
      clientId,
      periodStart: `${month}-01`,
      periodEnd: lastDay.toISOString().slice(0, 10),
      path,
      sizeBytes: PDF.length,
      generatedAt: new Date('2026-10-01T09:02:00Z'),
      sentAt: attrs.sentAt ?? null,
    })
    .returning();
  if (row === undefined) {
    throw new Error('relatório não gravado');
  }
  return row;
}

const download = (ulid: string) =>
  downloadRoute(new Request(`http://localhost/relatorios/${ulid}/baixar`), {
    params: Promise.resolve({ ulid }),
  });
const poll = (ulid: string) =>
  listRoute(new Request(`http://localhost/painel/relatorios/${ulid}/pdfs`), {
    params: Promise.resolve({ ulid }),
  });

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  await resetDb();
  await resetRedis();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('download do PDF (route handler)', () => {
  it('agência e portal baixam o PDF como anexo com o nome do relatório, sem cache e sem o caminho do disco; visualizador e criador também; outro cliente → 403; sem sessão → login (METRICAS-108, METRICAS-151, METRICAS-291)', async () => {
    const client = await createClient({ name: 'Padaria São João' });
    const report = await seedReport(client.id, '2026-09');
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });

    resetFakeRequest();
    const anonymous = await download(report.ulid);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toBe(loginUrl(`/relatorios/${report.ulid}/baixar`));

    await signIn(gestor.id);
    const response = await download(report.ulid);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="relatorio-2026-09-padaria-sao-joao.pdf"; filename*=UTF-8''relatorio-2026-09-padaria-sao-joao.pdf`,
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('content-length')).toBe(String(PDF.length));
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.subarray(0, 4).toString('latin1')).toBe('%PDF');
    for (const header of response.headers.values()) {
      expect(header).not.toContain('clients/');
    }
    const head = await downloadHead(
      new Request(`http://localhost/relatorios/${report.ulid}/baixar`, { method: 'HEAD' }),
      { params: Promise.resolve({ ulid: report.ulid }) },
    );
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');

    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client],
    });
    await signIn(admin.id);
    expect((await download(report.ulid)).status).toBe(200);
    // Qualquer papel que alcance o cliente baixa: visualizador do cliente e criador da agência.
    for (const role of [RoleName.ClientViewer, RoleName.Criador] as const) {
      const person = await createUser({
        role,
        ...(role === RoleName.ClientViewer ? { type: 'client' as const } : {}),
        clients: [client],
      });
      await signIn(person.id);
      expect((await download(report.ulid)).status, role).toBe(200);
    }

    const other = await createClient({ name: 'Outro Cliente' });
    const otherReport = await seedReport(other.id, '2026-09');
    const forbidden = await download(otherReport.ulid);
    expect(forbidden.status).toBe(403);
    const page = await forbidden.text();
    expect(page).toContain('Você não tem acesso a isto');
    expect(page).not.toContain(otherReport.path);
    await signIn(gestor.id);
    expect((await download(otherReport.ulid)).status).toBe(403);
  });

  it('o 403 do portal usa o texto do portal, sem "módulo" nem "permissão", e volta ao Seu painel; o da equipe cita o módulo (ESPEC-FASE-5, P-D19)', async () => {
    const client = await createClient({ name: 'Cliente Próprio' });
    const other = await createClient({ name: 'Cliente Alheio' });
    const otherReport = await seedReport(other.id, '2026-09');

    const portalUser = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client],
    });
    await signIn(portalUser.id);
    const portal = await download(otherReport.ulid);
    expect(portal.status).toBe(403);
    const portalPage = await portal.text();
    expect(portalPage).toContain(PORTAL_FORBIDDEN_CONTENT.happened);
    expect(portalPage).toContain(PORTAL_FORBIDDEN_CONTENT.whatToDo);
    expect(portalPage).toContain(`href="${ROUTES.clientHome}"`);
    expect(portalPage.toLowerCase()).not.toContain('módulo');
    expect(portalPage.toLowerCase()).not.toContain('permissão');

    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const team = await download(otherReport.ulid);
    expect(team.status).toBe(403);
    const teamPage = await team.text();
    expect(teamPage).toContain(ERROR_CONTENT[403].whatToDo);
    expect(teamPage).toContain(`href="${ROUTES.agencyHome}"`);
  });

  it('inexistente, malformado ou de cliente arquivado → 404; arquivo sumido do disco continua na lista e o download responde 404 que diz o que fazer, sem 500 (METRICAS-082, METRICAS-232, METRICAS-253)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client],
    });
    const report = await seedReport(client.id, '2026-09');
    await signIn(gestor.id);
    for (const ulid of [MISSING, 'nao-e-ulid', `${report.ulid}\u0000`]) {
      const response = await download(ulid);
      expect(response.status, ulid).toBe(404);
      expect(await response.text(), ulid).toContain('Página não encontrada');
    }

    await getStorage().delete(report.path);
    // O registro continua listado com "Baixar PDF" (METRICAS-232).
    const listed = await listClientReports(await contextFor(gestor), client, {
      includeRequests: true,
      now: NOW,
    });
    expect(listed.items[0]?.downloadHref).toBe(`/relatorios/${report.ulid}/baixar`);
    const gone = await download(report.ulid);
    expect(gone.status).toBe(404);
    const text = await gone.text();
    expect(text).toContain('Arquivo do relatório não encontrado');
    expect(text).toContain(REPORT_MESSAGES.fileMissing);
    expect(text).toContain(REPORT_MESSAGES.fileMissingTodo);
    expect(text).toContain('href="/painel/relatorios"');
    expect(text).not.toContain(report.path);
    await signIn(admin.id);
    const portalGone = await (await download(report.ulid)).text();
    expect(portalGone).toContain(REPORT_MESSAGES.fileMissingPortal);
    expect(portalGone).not.toContain('Gere-o de novo');
    expect(portalGone).toContain(REPORT_MESSAGES.fileMissingTodoPortal);
    expect(portalGone).toContain('href="/portal/relatorios"');

    const kept = await seedReport(client.id, '2026-08');
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, client.id));
    await signIn(gestor.id);
    expect((await download(kept.ulid)).status).toBe(404);
    // Também para quem vê todos os clientes (no Laravel o owner baixava como "…-cliente.pdf").
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    expect((await download(kept.ulid)).status).toBe(404);
  });
});

describe('lista de PDFs (GET da seção)', () => {
  it('os 12 mais recentes do cliente, do mais novo ao mais antigo, só os dele; o 13º sai da lista (mesmo com uma falha recente do mês dele) mas o link direto ainda baixa (METRICAS-066, METRICAS-113, METRICAS-293)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const other = await createClient({ name: 'Outro Cliente' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client, other] });
    const months = Array.from({ length: 13 }, (_, index) => {
      const date = new Date(Date.UTC(2025, 8 + index, 1));
      return date.toISOString().slice(0, 7);
    });
    const ulids = new Map<string, string>();
    for (const month of [...months].reverse()) {
      ulids.set(month, (await seedReport(client.id, month)).ulid);
    }
    const alien = await seedReport(other.id, '2026-09');
    // Uma falha recente do 13º mês (mais nova que o arquivo dele) não alarga a lista.
    await getDb()
      .insert(reportRequests)
      .values({
        clientId: client.id,
        periodStart: `${months[0]}-01`,
        status: ReportRequestStatus.Failed,
        errorMessage: REPORT_MESSAGES.generateFailed,
        createdAt: NOW,
        updatedAt: NOW,
        finishedAt: NOW,
      });
    const list = await listClientReports(await contextFor(gestor), client, {
      includeRequests: true,
      now: new Date(NOW.getTime() + 60_000),
    });
    expect(list.items.map((item) => item.month)).toEqual([...months].reverse().slice(0, 12));
    expect(JSON.stringify(list)).not.toContain(alien.ulid);
    await signIn(gestor.id);
    expect((await download(ulids.get(months[0] ?? '') ?? '')).status).toBe(200);
  });

  it('a agência recebe a lista do cliente em JSON sem cache, com "Gerando…" enquanto há pedido; portal 403, sem sessão 401, alheio 403, inexistente 404', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ready = await seedReport(client.id, '2026-08', {
      sentAt: new Date('2026-09-01T09:05:00Z'),
    });
    await getDb()
      .insert(reportRequests)
      .values({ clientId: client.id, periodStart: '2026-09-01', createdAt: NOW, updatedAt: NOW });

    resetFakeRequest();
    expect((await poll(client.ulid)).status).toBe(401);
    await signIn(gestor.id);
    const response = await poll(client.ulid);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const list = (await response.json()) as ReportListView;
    expect(list.pending).toBe(true);
    expect(list.items).toEqual([
      {
        month: '2026-09',
        label: 'Setembro/2026',
        state: 'generating',
        detail: 'Gerando…',
        downloadHref: null,
        sizeLabel: null,
      },
      {
        month: '2026-08',
        label: 'Agosto/2026',
        state: 'ready',
        detail: 'gerado 01/10/2026 06:02 · regerado depois do envio por e-mail',
        downloadHref: `/relatorios/${ready.ulid}/baixar`,
        sizeLabel: '3 KB',
      },
    ]);
    expect(JSON.stringify(list)).not.toContain('clients/');

    const alien = await createClient({ name: 'Cliente Alheio' });
    expect((await poll(alien.ulid)).status).toBe(403);
    expect((await poll(MISSING)).status).toBe(404);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client],
    });
    await signIn(admin.id);
    expect((await poll(client.ulid)).status).toBe(403);
  });
});

describe('"Gerar PDF" pela Server Action', () => {
  it('mês futuro volta com o erro no campo e o mês escolhido, sem sair da página; o sucesso traz a lista com "Gerando…" e a mensagem, sem redirecionar (METRICAS-080, METRICAS-220, METRICAS-267)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const form = (month: string) => {
      const data = new FormData();
      data.set('clientUlid', client.ulid);
      data.set('month', month);
      return data;
    };
    expect(await gerarRelatorioPdf(null, form('2026-11'))).toMatchObject({
      ok: false,
      errors: { month: [REPORT_MESSAGES.futureMonth] },
      values: { month: '2026-11' },
    });
    const queued = await gerarRelatorioPdf(null, form('2026-09'));
    expect(queued).toMatchObject({ ok: true, message: REPORT_MESSAGES.queued('Setembro/2026') });
    expect(queued?.ok === true ? queued.data?.list.items[0] : null).toMatchObject({
      month: '2026-09',
      state: 'generating',
    });
  });
});

describe('seção "Relatórios em PDF" nas telas', () => {
  it('agência: a lista do cliente escolhido (só dele), "Mês do PDF" com os 12 meses até o atual, "Gerar PDF" e o falho com a mensagem (METRICAS-138, METRICAS-139, METRICAS-281)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    await createSocialAccount({ clientId: client.id });
    const other = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client, other] });
    const report = await seedReport(client.id, '2026-09');
    const alien = await seedReport(other.id, '2026-07');
    await getDb().insert(reportRequests).values({
      clientId: client.id,
      periodStart: '2026-08-01',
      status: 'failed',
      errorMessage: REPORT_MESSAGES.generateFailed,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await signIn(gestor.id);

    const html = markup(await AgencyReportsPage(params({ cliente: client.ulid })));
    expect(html).toContain('Relatórios em PDF');
    expect(html).toContain('Mês do PDF');
    expect(html).toContain('Gerar PDF');
    expect(html).toContain('<option value="2026-10"');
    expect(html).toContain('<option value="2025-11"');
    expect(html).not.toContain('<option value="2025-10"');
    expect(html).toContain(`href="/relatorios/${report.ulid}/baixar"`);
    expect(html).toContain('Baixar PDF');
    expect(html).toContain(REPORT_MESSAGES.generateFailed);
    expect(html).not.toContain(alien.ulid);
    expect(html).not.toContain('clients/');

    const empty = markup(await AgencyReportsPage(params({ cliente: other.ulid })));
    expect(empty).toContain(`href="/relatorios/${alien.ulid}/baixar"`);
    expect(empty).not.toContain(report.ulid);
  });

  it('portal: só a lista para baixar, sem "Gerar PDF", sem "Gerando…" nem erro técnico; vazio diz quando o relatório chega; segue o seletor de clientes (METRICAS-121, TELAS-181)', async () => {
    const client = await createClient({ name: 'Padaria Central' });
    const second = await createClient({ name: 'Bonsai Studio' });
    const report = await seedReport(client.id, '2026-09');
    await getDb()
      .insert(reportRequests)
      .values([
        { clientId: client.id, periodStart: '2026-08-01', createdAt: NOW, updatedAt: NOW },
        {
          clientId: client.id,
          periodStart: '2026-07-01',
          status: 'failed',
          errorMessage: REPORT_MESSAGES.generateFailed,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ]);
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client, second],
    });
    await signIn(admin.id);

    const html = markup(await PortalReportsPage(params({ cliente: client.ulid })));
    expect(html).toContain('Relatórios em PDF');
    expect(html).toContain(`href="/relatorios/${report.ulid}/baixar"`);
    expect(html).toContain('Setembro/2026');
    for (const technical of [
      'Gerar PDF',
      'Mês do PDF',
      'Gerando…',
      REPORT_MESSAGES.generateFailed,
    ]) {
      expect(html).not.toContain(technical);
    }
    expect(html).not.toContain('Agosto/2026');

    const empty = markup(await PortalReportsPage(params({ cliente: second.ulid })));
    expect(empty).toContain(REPORT_MESSAGES.emptyTitle);
    expect(empty).toContain(REPORT_MESSAGES.emptyPortal);
    expect(empty).not.toContain(report.ulid);

    const viewer = await createUser({
      role: RoleName.ClientViewer,
      type: 'client',
      clients: [second],
    });
    await signIn(viewer.id);
    const viewerHtml = markup(await PortalReportsPage(params()));
    expect(viewerHtml).toContain(REPORT_MESSAGES.emptyPortalNoEmail);
  });
});

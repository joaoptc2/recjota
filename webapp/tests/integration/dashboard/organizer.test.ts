import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardPage from '@/app/painel/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { getAgencyDashboard } from '@/server/modules/dashboard/queries';
import { ConnectionStatus, RoleName } from '@/shared/enums';
import { DASHBOARD_MESSAGES } from '@/shared/rules/dashboard';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createSocialAccount, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Painel inicial no modo organizador (`INSTAGRAM_ENABLED=false`, Fase 1; ARQUITETURA §34): "Para
 * publicar hoje" e "Atrasados" no lugar de "Publicações com falha" e "Contas que vão parar de
 * publicar", nos cartões e nos blocos, com o escopo de tenant e o dia no fuso de cada cliente.
 */

// 15:00 UTC = 12:00 em São Paulo (10/03) e 00:00 de 11/03 em Tóquio.
const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

function organizer(enabled = false) {
  vi.stubEnv('INSTAGRAM_ENABLED', enabled ? 'true' : 'false');
  resetEnvCache();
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
  organizer(false);
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function scenario() {
  const sp = await createClient({ name: 'Café Aurora', timezone: 'America/Sao_Paulo' });
  const tokyo = await createClient({ name: 'Sushi Kaze', timezone: 'Asia/Tokyo' });
  const other = await createClient({ name: 'Loja Alheia', timezone: 'America/Sao_Paulo' });
  const archived = await createClient({ name: 'Arquivado', timezone: 'America/Sao_Paulo' });
  const post = (
    clientId: number,
    state: Parameters<typeof createPost>[0] extends infer A
      ? A extends { state?: infer S }
        ? S
        : never
      : never,
    hours: number,
    caption: string,
  ) => createPost({ clientId, state, scheduledAt: at(hours), caption });

  const spToday1 = await post(sp.id, 'approved', 2, 'SP hoje 14h');
  const spToday2 = await post(sp.id, 'scheduled', 10, 'SP hoje 22h');
  await post(sp.id, 'approved', 13, 'SP amanhã 01h');
  const spLate1 = await post(sp.id, 'scheduled', -1, 'SP atrasado 1h');
  const spLate2 = await post(sp.id, 'approved', -72, 'SP atrasado 3 dias');
  await post(sp.id, 'published', -1, 'SP publicado');
  await post(sp.id, 'draft', 1, 'SP rascunho');
  await post(sp.id, 'awaitingClient', -1, 'SP aguardando');
  await post(sp.id, 'failed', -2, 'SP falhou');
  const deleted = await post(sp.id, 'approved', 3, 'SP excluído');
  await getDb().update(posts).set({ deletedAt: NOW }).where(eq(posts.id, deleted.id));

  const tokyoToday = await post(tokyo.id, 'approved', 23, 'Tóquio hoje 23h');
  await post(tokyo.id, 'approved', 25, 'Tóquio amanhã');

  await post(other.id, 'approved', 1, 'Alheio hoje');
  await post(other.id, 'scheduled', -5, 'Alheio atrasado');
  await post(archived.id, 'approved', 1, 'Arquivado hoje');
  await post(archived.id, 'approved', -1, 'Arquivado atrasado');
  await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archived.id));

  // Uma conta com o token vencendo: no organizador não aparece em lugar nenhum.
  await createSocialAccount({
    clientId: sp.id,
    connectionStatus: ConnectionStatus.Connected,
    tokenExpiresAt: at(24),
  });
  return { sp, tokyo, other, spToday1, spToday2, spLate1, spLate2, tokyoToday };
}

describe('painel do organizador (publicação automática desligada)', () => {
  it('owner: "Para publicar hoje" no fuso de cada cliente e "Atrasados" do mais recente ao mais antigo, com contadores nos cartões no lugar de falhas e tokens', async () => {
    const s = await scenario();
    const owner = await createUser({ role: RoleName.Owner });
    const dashboard = await getAgencyDashboard(await contextFor(owner), NOW);

    expect(dashboard.mode).toBe('organizer');
    expect(dashboard.today.map((row) => row.caption)).toEqual(
      ['SP hoje 14h', 'SP hoje 22h', 'Alheio hoje', 'Tóquio hoje 23h'].sort(
        (a, b) => order(a) - order(b),
      ),
    );
    expect(dashboard.today.map((row) => row.ulid)).toContain(s.tokyoToday.ulid);
    expect(dashboard.overdue.map((row) => row.caption)).toEqual([
      'SP atrasado 1h',
      'Alheio atrasado',
      'SP atrasado 3 dias',
    ]);
    expect(dashboard.overdue[0]).toMatchObject({
      href: `/painel/posts/${s.spLate1.ulid}`,
      deadline: { text: DASHBOARD_MESSAGES.overdueLine, overdue: true },
    });
    expect(dashboard.stats.map((stat) => [stat.label, stat.value])).toEqual([
      [DASHBOARD_MESSAGES.statAwaiting, 1],
      [DASHBOARD_MESSAGES.statDueSoon, 0],
      ['Para publicar hoje', 4],
      ['Atrasados', 3],
    ]);
    expect(dashboard.stats.find((stat) => stat.label === 'Atrasados')?.tone).toBe('alert');
    expect(dashboard.failed).toEqual([]);
    expect(dashboard.expiringAccounts).toEqual([]);
  });

  it('tenancy: o gestor só vê os posts dos clientes vinculados a ele', async () => {
    const s = await scenario();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [s.sp] });
    const dashboard = await getAgencyDashboard(await contextFor(gestor), NOW);
    expect(dashboard.today.map((row) => row.ulid)).toEqual([s.spToday1.ulid, s.spToday2.ulid]);
    expect(dashboard.overdue.map((row) => row.ulid)).toEqual([s.spLate1.ulid, s.spLate2.ulid]);
    expect(dashboard.stats.find((stat) => stat.label === 'Para publicar hoje')?.value).toBe(2);
    expect(dashboard.stats.find((stat) => stat.label === 'Atrasados')?.value).toBe(2);

    const outsider = await createUser({ role: RoleName.Gestor, clients: [s.other] });
    const theirs = await getAgencyDashboard(await contextFor(outsider), NOW);
    expect(theirs.today.map((row) => row.caption)).toEqual(['Alheio hoje']);
    expect(theirs.overdue.map((row) => row.caption)).toEqual(['Alheio atrasado']);
  });

  it('a página: blocos e cartões do organizador, sem "Publicações com falha" nem "Contas que vão parar de publicar"; vazios dizem o próximo passo', async () => {
    const client = await createClient({ name: 'Café Aurora', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    resetFakeRequest();
    const { token } = await createSession(gestor.id, {});
    fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
    const html = renderToStaticMarkup(
      (await DashboardPage()) as Parameters<typeof renderToStaticMarkup>[0],
    ).replaceAll('<!-- -->', '');
    expect(html).toContain('data-testid="dashboard-today"');
    expect(html).toContain('data-testid="dashboard-overdue"');
    expect(html).toContain(DASHBOARD_MESSAGES.todayEmpty);
    expect(html).toContain(DASHBOARD_MESSAGES.todayEmptyHint.replaceAll('"', '&quot;'));
    expect(html).toContain(DASHBOARD_MESSAGES.overdueEmpty);
    expect(html).toContain(DASHBOARD_MESSAGES.overdueEmptyHint);
    for (const gone of [
      'Publicações com falha',
      'Contas que vão parar de publicar',
      'Tokens expirando',
      'data-testid="dashboard-failed"',
      'data-testid="dashboard-tokens"',
    ]) {
      expect(html).not.toContain(gone);
    }
  });

  it('com a publicação automática ligada, o painel de sempre (falhas e tokens) e nada do organizador', async () => {
    organizer(true);
    await scenario();
    const owner = await createUser({ role: RoleName.Owner });
    const dashboard = await getAgencyDashboard(await contextFor(owner), NOW);
    expect(dashboard.mode).toBe('automatic');
    expect(dashboard.today).toEqual([]);
    expect(dashboard.overdue).toEqual([]);
    expect(dashboard.stats.map((stat) => stat.label)).toEqual([
      DASHBOARD_MESSAGES.statAwaiting,
      DASHBOARD_MESSAGES.statDueSoon,
      DASHBOARD_MESSAGES.statFailed,
      DASHBOARD_MESSAGES.statTokens,
    ]);
    expect(dashboard.failed.map((row) => row.caption)).toEqual(['SP falhou']);
    expect(dashboard.expiringAccounts).toHaveLength(1);
  });
});

/** Ordem esperada de "para hoje": pelo instante (Alheio 16:00Z, SP 17:00Z, SP 01:00Z+1, Tóquio 14:00Z+1). */
function order(caption: string): number {
  return (
    { 'Alheio hoje': 1, 'SP hoje 14h': 2, 'SP hoje 22h': 3, 'Tóquio hoje 23h': 4 }[caption] ?? 99
  );
}

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMetadata as eventMetadata } from '@/app/painel/calendario/eventos/[ulid]/page';
import { generateMetadata as clientEditMetadata } from '@/app/painel/clientes/[ulid]/editar/page';
import { generateMetadata as clientMetadata } from '@/app/painel/clientes/[ulid]/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { calendarEvents, clients, posts } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { loadEventPage } from '@/server/modules/calendar-events/queries';
import { loadClientDetailPage, loadClientEditPage } from '@/server/modules/clients/queries';
import { loadPortalPostPage } from '@/server/modules/portal/queries';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Título da aba das páginas com `generateMetadata` que podem negar acesso
 * (pendência do D2): no 403, o título da página de acesso negado — antes o
 * `forbidden()` saía do `generateMetadata` e o Next resolvia os metadados
 * pela convenção do not-found ("Página não encontrada"). No 404, o
 * `notFound()` continua saindo de lá (o título do `not-found.tsx`). E a
 * leitura da página e a do `generateMetadata` são uma só por requisição
 * (pendência METADATA-DUPLA).
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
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

// `forbidden()` do Next 16 (experimental.authInterrupts, ligado no next.config.ts).
beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});
afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

const MISSING = '01J0000000000000000000000Z';
const FORBIDDEN_TITLE = { title: 'Você não tem acesso a isto' };

describe('título da aba no 403 e no 404 (generateMetadata)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('cliente, editar cliente e evento: o próprio título; de outro cliente, o do acesso negado; inexistente, 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const [own, alien] = await getDb()
      .insert(calendarEvents)
      .values([
        {
          clientId: acme.id,
          title: 'Reunião de pauta',
          startsAt: new Date('2027-03-10T17:00:00Z'),
        },
        {
          clientId: foreign.id,
          title: 'Evento alheio',
          startsAt: new Date('2027-03-10T17:00:00Z'),
        },
      ])
      .returning();
    await signIn(gestor.id);

    const params = (ulid: string) => ({ params: Promise.resolve({ ulid }) });
    expect(await clientMetadata(params(acme.ulid))).toEqual({ title: 'Acme Café' });
    expect(await clientMetadata(params(foreign.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(clientMetadata(params(MISSING)))).toBe(404);

    expect(await clientEditMetadata(params(acme.ulid))).toEqual({ title: 'Editar Acme Café' });
    expect(await clientEditMetadata(params(foreign.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(clientEditMetadata(params(MISSING)))).toBe(404);

    expect(await eventMetadata(params(own?.ulid ?? ''))).toEqual({ title: 'Reunião de pauta' });
    expect(await eventMetadata(params(alien?.ulid ?? ''))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(eventMetadata(params(MISSING)))).toBe(404);

    // Editar exige `update`: o criador vinculado vê o cliente, mas não a edição (403).
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    expect(await clientMetadata(params(acme.ulid))).toEqual({ title: 'Acme Café' });
    expect(await clientEditMetadata(params(acme.ulid))).toEqual(FORBIDDEN_TITLE);
  });
});

describe('uma leitura por requisição para a página e o generateMetadata', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o mesmo contexto recebe a mesma leitura (sem consultar de novo); outro contexto lê de novo, com a policy', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    const post = await createPost({ clientId: acme.id, state: 'awaitingClient' });
    const [event] = await getDb()
      .insert(calendarEvents)
      .values({ clientId: acme.id, title: 'Pauta', startsAt: new Date('2027-03-10T17:00:00Z') })
      .returning();
    const ctx = await contextFor(gestor);
    const clientCtx = await contextFor(approver);

    const first = await loadPortalPostPage(clientCtx, post.ulid);
    const detail = await loadClientDetailPage(ctx, acme.ulid);
    const edit = await loadClientEditPage(ctx, acme.ulid);
    const page = await loadEventPage(ctx, event?.ulid ?? '');

    // Some tudo do banco: a segunda chamada da mesma requisição não consulta de novo.
    await getDb().update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, post.id));
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, acme.id));
    expect(await loadPortalPostPage(clientCtx, post.ulid)).toBe(first);
    expect(await loadClientDetailPage(ctx, acme.ulid)).toBe(detail);
    expect(await loadClientEditPage(ctx, acme.ulid)).toBe(edit);
    expect(await loadEventPage(ctx, event?.ulid ?? '')).toBe(page);

    // Outra requisição (outro contexto) lê de novo e vê o banco atual.
    await expect(loadPortalPostPage(await contextFor(approver), post.ulid)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(loadClientDetailPage(await contextFor(gestor), acme.ulid)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('a negativa também é a mesma nas duas chamadas (o 403 não vira acesso na segunda)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const ctx = await contextFor(gestor);
    const first = loadClientDetailPage(ctx, foreign.ulid);
    await expect(first).rejects.toBeInstanceOf(ForbiddenError);
    expect(loadClientDetailPage(ctx, foreign.ulid)).toBe(first);
  });
});
